import * as vscode from 'vscode';
import { startCallbackServer } from './LoginCallbackServer';
import { backendUrl } from './ExtensionConfig';
import {
    BackendUnavailableError,
    NotAuthenticatedError,
    TokenManager,
    TokenGrant,
} from './TokenManager';

export { BackendUnavailableError, NotAuthenticatedError } from './TokenManager';

const LOGIN_TIMEOUT_MS = 120_000;
const EXCHANGE_TIMEOUT_MS = 10_000;
/** While tokens are kept but the backend can't be reached, look again this often. */
const RECHECK_INTERVAL_MS = 15_000;

/**
 * A non-2xx answer from the backend. The message is the backend's `error` text when the body is the JSON error
 * envelope (`{ error, code }`, V1 spec §12.2), else `HTTP <status>: <body>`; `code` is the envelope's code.
 */
export class HttpStatusError extends Error {
    public readonly code?: string;
    constructor(public readonly status: number, body: string) {
        let envelope: any;
        try { envelope = JSON.parse(body); } catch { envelope = undefined; }
        const text = envelope && typeof envelope === 'object' ? (envelope.error || envelope.message) : undefined;
        super(typeof text === 'string' && text ? text.slice(0, 500) : `HTTP ${status}: ${String(body).slice(0, 300)}`);
        this.name = 'HttpStatusError';
        if (envelope && typeof envelope.code === 'string') this.code = envelope.code;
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
    /** Tokens exist, but the profile couldn't be fetched because the backend is unreachable. */
    private _backendUnavailable = false;
    private _recheckTimer: NodeJS.Timeout | undefined;
    private _focusSubscription: { dispose(): unknown } | undefined;
    private readonly _onAuthChanged = new vscode.EventEmitter<AuthUser | null>();
    private readonly _onAvailabilityChanged = new vscode.EventEmitter<boolean>();

    /** How often to look again while the backend is unreachable (tests shorten it). */
    public recheckIntervalMs = RECHECK_INTERVAL_MS;

    public readonly onAuthChanged = this._onAuthChanged.event;
    /** Fires `true` when the backend becomes unreachable while tokens are kept, `false` when it is back (or the session ended). */
    public readonly onAvailabilityChanged = this._onAvailabilityChanged.event;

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
        this._stopRecheck();
        this._backendUnavailable = false;
        this._currentUser = null;
        const tokens = new TokenManager({
            secrets: context.secrets,
            backendUrl, // the quantumStudio.backendUrl setting, read on every request (V2-T)
            onSessionExpired: () => this._notifySessionExpired(),
        });
        this._tokens = tokens;
        context.subscriptions.push({ dispose: () => { tokens.dispose(); this._stopRecheck(); } });

        // The session ended (expired) or changed in another VS Code window.
        tokens.onDidChangeSession(({ signedIn }) => {
            if (signedIn) {
                this.getStatus().then((user) => { if (user) this._onAuthChanged.fire(user); }).catch(() => { });
            } else {
                this._setUnavailable(false);
                if (this._currentUser) {
                    this._currentUser = null;
                    this._onAuthChanged.fire(null);
                }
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

        const loginUrl = `${backendUrl()}/api/auth/login`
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
        const revoked = await this._tokens?.signOut();
        this._currentUser = null;
        this._setUnavailable(false);
        this._onAuthChanged.fire(null);
        if (revoked === false) {
            // V2-T (T2): the local sign-out always works; say so when the server-side session could not be ended.
            vscode.window.showWarningMessage('Signed out of Quantum Studio on this computer. The backend could not be reached to end the session on the server; it ends by itself when it expires.');
        } else {
            vscode.window.showInformationMessage('Signed out of Quantum Studio.');
        }
    }

    /**
     * Validates the session against the backend. Returns null if not signed in.
     * If the backend is only unreachable the user stays signed in: the cached profile is returned.
     */
    public async getStatus(): Promise<AuthUser | null> {
        if (!this._tokens?.hasSession) {
            this._currentUser = null;
            this._setUnavailable(false);
            return null;
        }
        try {
            const user = await this._fetchMe();
            this._currentUser = user;
            this._setUnavailable(false);
            return user;
        } catch (err) {
            const rejected = err instanceof NotAuthenticatedError
                || (err instanceof HttpStatusError && (err.status === 401 || err.status === 403));
            if (!rejected) {
                // Network trouble, backend down or a server error: not a sign-out. Keep the tokens
                // and what we know. With no cached profile the user can't be shown yet, so flag
                // "backend unavailable" (not signed out) and look again by itself.
                if (!this._currentUser && this._tokens?.hasSession) this._setUnavailable(true);
                return this._currentUser;
            }
            this._currentUser = null;
            this._setUnavailable(false);
            return null;
        }
    }

    /**
     * The `quantumStudio.backendUrl` setting changed (V2-T): the stored tokens are kept, and the sign-in is
     * checked again against the new backend. The cached profile belonged to the old one, so it is dropped first:
     * an unreachable new backend shows "backend unavailable" (and is re-checked), not a stale "signed in".
     */
    public async recheckAfterBackendChange(): Promise<AuthUser | null> {
        this._currentUser = null;
        const user = await this.getStatus();
        this._onAuthChanged.fire(user);
        return user;
    }

    /** True while tokens are kept but the backend can't be reached to load the profile: show "backend unavailable", not the sign-in lock. */
    public get backendUnavailable(): boolean {
        return this._backendUnavailable;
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

    private _setUnavailable(unavailable: boolean): void {
        if (unavailable === this._backendUnavailable) return;
        this._backendUnavailable = unavailable;
        if (unavailable) this._startRecheck(); else this._stopRecheck();
        this._onAvailabilityChanged.fire(unavailable);
    }

    /** Look again every `recheckIntervalMs` and whenever the window gets focus, until the backend answers. */
    private _startRecheck(): void {
        this._stopRecheck();
        const timer = setInterval(() => {
            if (vscode.window.state?.focused === false) return;   // nobody is looking
            void this._recheck();
        }, this.recheckIntervalMs);
        timer.unref?.();
        this._recheckTimer = timer;
        this._focusSubscription = vscode.window.onDidChangeWindowState?.((e) => { if (e.focused) void this._recheck(); });
    }

    private _stopRecheck(): void {
        if (this._recheckTimer) { clearInterval(this._recheckTimer); this._recheckTimer = undefined; }
        this._focusSubscription?.dispose();
        this._focusSubscription = undefined;
    }

    private _rechecking = false;

    /** One look at the backend; announces the user once it answers. */
    private async _recheck(): Promise<void> {
        if (this._rechecking || !this._backendUnavailable) return;
        this._rechecking = true;
        try {
            const user = await this.getStatus();
            if (user) this._onAuthChanged.fire(user);
        } catch { /* stays unavailable; try again later */ } finally {
            this._rechecking = false;
        }
    }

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
            res = await fetch(`${backendUrl()}/api/auth/exchange`, {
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
