import { BackendUnavailableError, HttpStatusError, NotAuthenticatedError } from './AuthService';
import { backendUrl } from './ExtensionConfig';

/**
 * What to tell the user when a backend call fails (V2-T, spec T2): the backend's own `error` text and `code`
 * (V1 spec §12.2 envelope) when it sent one, else a plain reason (signed out, unreachable, timed out).
 */
export interface UserError { message: string; code: string }

export function describeError(err: unknown): UserError {
    if (err instanceof NotAuthenticatedError) {
        return { message: 'You are not signed in (or your session ended). Please sign in.', code: 'NOT_AUTHENTICATED' };
    }
    if (err instanceof BackendUnavailableError) {
        return { message: err.message || `The Quantum Studio backend at ${backendUrl()} cannot be reached.`, code: 'BACKEND_UNAVAILABLE' };
    }
    if (err instanceof HttpStatusError) {
        if (err.status === 401 || err.status === 403) {
            return { message: 'Your session has expired. Please sign in again.', code: 'NOT_AUTHENTICATED' };
        }
        return { message: err.message, code: err.code || 'HTTP_ERROR' };
    }
    const e = err as any;
    const name = String(e?.name || '');
    if (name === 'TimeoutError' || name === 'AbortError') {
        return { message: 'The Quantum Studio backend did not answer in time.', code: 'CLIENT_TIMEOUT' };
    }
    // fetch() rejects with a TypeError ("fetch failed") whose `cause` says why (ECONNREFUSED, ENOTFOUND, …).
    if (e instanceof TypeError && /fetch failed/i.test(String(e.message))) {
        const c = (err as any)?.cause;
        const cause = c?.code || c?.message || 'network error';
        return { message: `Cannot reach the Quantum Studio backend at ${backendUrl()} (${cause}).`, code: 'BACKEND_UNAVAILABLE' };
    }
    const message = String(e?.message || e || 'Unknown error').slice(0, 500);
    return { message, code: typeof e?.code === 'string' && /^[A-Z_]{3,40}$/.test(e.code) ? e.code : 'CLIENT_ERROR' };
}

/** "message (CODE)" for one-line notifications and inline notes. */
export function errorText(err: unknown): string {
    const { message, code } = describeError(err);
    return code && code !== 'CLIENT_ERROR' && !message.includes(code) ? `${message} (${code})` : message;
}
