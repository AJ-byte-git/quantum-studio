import * as vscode from 'vscode';
import { startCallbackServer } from './LoginCallbackServer';
import {
    BackendUnavailableError,
    NotAuthenticatedError,
    TokenManager,
    TokenGrant,
} from './TokenManager';

export { BackendUnavailableError, NotAuthenticatedError } from './TokenManager';

const BACKEND_URL = 'http://localhost:3000';
const LOGIN_TIMEOUT_MS = 120_000;
const EXCHANGE_TIMEOUT_MS = 10_000;

/** A non-2xx answer from `authenticatedGet`; the message keeps the historical `HTTP <status>: <body>` shape. */
export class HttpStatusError extends Error {
    constructor(public readonly status: number, body: string) {
        super(`HTTP ${status}: ${body}`);
        this.name = 'HttpStatusError';
    }
}

export interface AuthUser {
    sub: string;
    email: string;
    name: string;
    preferredUsername: string;
    roles: string[];
}

/**
 * AuthService — singleton that manages Keycloak authentication for the VS Code extension.
 *
 * Login flow (V2-AUTH):
 *  1. Start a one-shot local server on 127.0.0.1:<random port>/callback/<random secret>.
 *  2. Open the browser at /api/auth/login?redirect=<that url>&nonce=<n>.
 *  3. After the Keycloak login the backend redirects the browser to the local server
 *     with a one-time `code` (never a token).
 *  4. POST /api/auth/exchange {code} returns the access + refresh tokens, which the
 *     TokenManager keeps in SecretStorage.
 *  5. GET /api/auth/me (Bearer) fills in the user profile.
 *
 * All tokens are owned by TokenManager: refresh, retry and expiry live there.
 */
export class AuthService {
    private static _instance: AuthService;
    private _currentUser: AuthUser | null = null;
    private _tokens: TokenManager | null = null;
    private _loginInFlight: Promise<void> | null = null;
    private readonly _onAuthChanged = new vscode.EventEmitter<AuthUser | null>();

    public readonly onAuthChanged = this._onAuthChanged.event;

    private constructor() { }

    public static getInstance(): AuthService {
        if (!AuthService._instance) {
            AuthService._instance = new AuthService();
        }
        return AuthService._instance;
    }

    // ─── Lifecycle ────────────────────────────────────────────────────────────

    public async initialize(context: vscode.ExtensionContext): Promise<AuthUser | null> {
        this._tokens?.dispose();
        const tokens = new TokenManager({
            secrets: context.secrets,
            backendUrl: BACKEND_URL,
            onSessionExpired: () => this._notifySessionExpired(),
        });
        this._tokens = tokens;
        context.subscriptions.push({ dispose: () => tokens.dispose() });

        // The session ended (expired) or changed in another VS Code window.
        tokens.onDidChangeSession(({ signedIn }) => {
            if (signedIn) {
                this.getStatus().then((user) => { if (user) this._onAuthChanged.fire(user); }).catch(() => { });
            } else if (this._currentUser) {
                this._currentUser = null;
                this._onAuthChanged.fire(null);
            }
        });

        await tokens.ready();
        if (!tokens.hasSession) return null;

        const user = await this.getStatus();
        if (user) this._onAuthChanged.fire(user);
        return user;
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /**
     * Opens the Keycloak login page in the system browser; completes when the user
     * has signed in (or the 2-minute window ran out).
     */
    public login(): Promise<void> {
        if (!this._loginInFlight) {
            this._loginInFlight = this._login().finally(() => { this._loginInFlight = null; });
        }
        return this._loginInFlight;
    }

    private async _login(): Promise<void> {
        const tokens = this._requireTokens();
        const callback = await startCallbackServer(LOGIN_TIMEOUT_MS);

        const loginUrl = `${BACKEND_URL}/api/auth/login`
            + `?redirect=${encodeURIComponent(callback.redirectUrl)}&nonce=${encodeURIComponent(callback.nonce)}`;
        // Opening is async and can fail; the timeout below still ends the attempt.
        void Promise.resolve(vscode.env.openExternal(vscode.Uri.parse(loginUrl))).catch(() => { });

        const outcome = await callback.result;
        callback.close();

        if (outcome.kind === 'timeout') {
            vscode.window.showWarningMessage('Sign-in cancelled or timed out (2 min).');
            return;
        }
        if (outcome.kind === 'error') {
            vscode.window.showErrorMessage('Sign-in failed or was cancelled. Please try again.');
            return;
        }

        let grant: TokenGrant;
        try {
            grant = await this._exchange(outcome.code);
        } catch (err) {
            const message = err instanceof BackendUnavailableError
                ? 'Signed in, but the Quantum Studio backend could not be reached to finish. Please try again.'
                : 'Sign-in could not be completed (the sign-in code was rejected). Please try again.';
            vscode.window.showErrorMessage(message);
            return;
        }
        await tokens.setSession(grant);

        try {
            const user = await this._fetchMe();
            this._currentUser = user;
            this._onAuthChanged.fire(user);
            vscode.window.showInformationMessage(`✅ Signed in as ${user.name || user.preferredUsername}`);
        } catch {
            vscode.window.showErrorMessage('Signed in but failed to fetch user profile. Please try again.');
        }
    }

    /**
     * Ends the session: the backend revokes the tokens at Keycloak (back-channel, no
     * browser tab; errors ignored), then the tokens are cleared locally.
     */
    public async logout(): Promise<void> {
        await this._tokens?.signOut();
        this._currentUser = null;
        this._onAuthChanged.fire(null);
        vscode.window.showInformationMessage('Signed out of Quantum Studio.');
    }

    /**
     * Validates the session against the backend. Returns null if not signed in.
     * If the backend is only unreachable the user stays signed in: the cached profile is returned.
     */
    public async getStatus(): Promise<AuthUser | null> {
        if (!this._tokens?.hasSession) {
            this._currentUser = null;
            return null;
        }
        try {
            const user = await this._fetchMe();
            this._currentUser = user;
            return user;
        } catch (err) {
            const rejected = err instanceof NotAuthenticatedError
                || (err instanceof HttpStatusError && (err.status === 401 || err.status === 403));
            if (!rejected) {
                // Network trouble, backend down or a server error: not a sign-out. Keep what we know.
                return this._currentUser;
            }
            this._currentUser = null;
            return null;
        }
    }

    /** Synchronously returns cached user — no network call. */
    public get currentUser(): AuthUser | null {
        return this._currentUser;
    }

    /**
     * fetch() against the backend with the Bearer token: refreshes an expiring token first
     * and retries once after a 401/403. `path` starts with `/`.
     * @throws NotAuthenticatedError when signed out, BackendUnavailableError when a refresh can't reach the backend
     */
    public async authFetch(path: string, init?: RequestInit): Promise<Response> {
        return this._requireTokens().authFetch(path, init);
    }

    /** Performs an authenticated GET and returns the parsed JSON body. */
    public async authenticatedGet(path: string): Promise<unknown> {
        const res = await this.authFetch(path, { method: 'GET', headers: { Accept: 'application/json' } });
        const body = await res.text();
        if (!res.ok) {
            throw new HttpStatusError(res.status, body);
        }
        try { return JSON.parse(body); } catch { return {}; }
    }

    // ─── Private helpers ──────────────────────────────────────────────────────

    private _requireTokens(): TokenManager {
        if (!this._tokens) throw new NotAuthenticatedError();
        return this._tokens;
    }

    private async _fetchMe(): Promise<AuthUser> {
        return await this.authenticatedGet('/api/auth/me') as AuthUser;
    }

    /** POST /api/auth/exchange: the one-time code → the tokens. */
    private async _exchange(code: string): Promise<TokenGrant> {
        let res: Response;
        try {
            res = await fetch(`${BACKEND_URL}/api/auth/exchange`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify({ code }),
                signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
            });
        } catch {
            throw new BackendUnavailableError();
        }
        let body: any;
        try { body = await res.json(); } catch { body = undefined; }
        if (res.status === 200 && typeof body?.accessToken === 'string' && typeof body.refreshToken === 'string') {
            return { accessToken: body.accessToken, refreshToken: body.refreshToken, expiresIn: Number(body.expiresIn) };
        }
        if (res.status >= 500 || res.status === 429) throw new BackendUnavailableError();
        throw new NotAuthenticatedError('The sign-in code was rejected.');
    }

    /** One notification when the session really expired; TokenManager de-duplicates per sign-in. */
    private _notifySessionExpired(): void {
        void Promise.resolve(vscode.window.showWarningMessage('Your Quantum Studio sign-in has expired.', 'Sign in'))
            .then((choice) => { if (choice === 'Sign in') return this.login(); })
            .catch(() => { });
    }
}

/** Short reason for a failed fetch(): `ECONNREFUSED`, `timeout`, … */
export function describeFetchError(err: unknown): string {
    const e = err as any;
    return String(e?.cause?.code || e?.cause?.message || e?.message || 'unknown error');
}

/** Shared authenticated fetch for every service: see AuthService.authFetch. */
export function authFetch(path: string, init?: RequestInit): Promise<Response> {
    return AuthService.getInstance().authFetch(path, init);
}
