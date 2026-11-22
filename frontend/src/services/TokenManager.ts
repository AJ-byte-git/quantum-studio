import * as vscode from 'vscode';

/**
 * TokenManager — the single owner of the sign-in tokens.
 *
 * - Tokens live in SecretStorage only; they are never sent to the webview or logged.
 * - `getAccessToken()` refreshes a token that expires within 60 s. Concurrent callers
 *   (and the reactive path) share one in-flight refresh (single-flight).
 * - `authFetch()` sends a request with the Bearer token; a 401/403 triggers one
 *   refresh and one retry, never a loop.
 * - Refresh outcomes: success → carry on; `REFRESH_EXPIRED` → signed out (tokens
 *   cleared, one notification); `AUTH_UNAVAILABLE`, a network error or the backend
 *   being down → NOT signed out, tokens kept.
 * - Another VS Code window changing the tokens is picked up through
 *   `SecretStorage.onDidChange`.
 */

const STORAGE_KEY = 'quantum-studio.tokens';
/** Legacy format: a bare access token string, no refresh token. Read for the upgrade path only. */
const LEGACY_KEY = 'quantum-studio.access_token';

/** Refresh when the access token has less than this left. */
export const REFRESH_MARGIN_MS = 60_000;
/** A 401/403 right after the token was obtained is not about expiry: don't refresh again. */
const FRESH_TOKEN_MS = 10_000;
const REFRESH_TIMEOUT_MS = 15_000;
const LOGOUT_TIMEOUT_MS = 5_000;

export const ERROR_CODES = {
    notAuthenticated: 'NOT_AUTHENTICATED',
    backendUnavailable: 'BACKEND_UNAVAILABLE',
} as const;

/** The user is signed out (or the session has just really expired). */
export class NotAuthenticatedError extends Error {
    public readonly code = ERROR_CODES.notAuthenticated;
    constructor(message = 'Not authenticated. Please sign in first.') {
        super(message);
        this.name = 'NotAuthenticatedError';
    }
}

/** The sign-in service or backend can't be reached right now. The user is still signed in. */
export class BackendUnavailableError extends Error {
    public readonly code = ERROR_CODES.backendUnavailable;
    constructor(message = 'The Quantum Studio backend is unavailable right now. Please try again shortly.') {
        super(message);
        this.name = 'BackendUnavailableError';
    }
}

/** What is kept in SecretStorage (as one JSON string). */
interface StoredTokens {
    accessToken: string;
    /** null for a legacy access-token-only secret (stored before refresh support). */
    refreshToken: string | null;
    /** Epoch ms when the access token expires. */
    accessExpiresAt: number;
}

/** What the backend returns from /exchange and /refresh. */
export interface TokenGrant {
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
}

/** The slice of `vscode.SecretStorage` used here. */
export interface SecretsLike {
    get(key: string): Thenable<string | undefined> | Promise<string | undefined>;
    store(key: string, value: string): Thenable<void> | Promise<void>;
    delete(key: string): Thenable<void> | Promise<void>;
    onDidChange: (listener: (e: { key: string }) => unknown) => { dispose(): unknown };
}

export interface TokenManagerOptions {
    secrets: SecretsLike;
    /** e.g. `http://localhost:3000`, or a function read on every request (the `quantumStudio.backendUrl` setting). */
    backendUrl: string | (() => string);
    /** Called at most once per sign-in when the session really expired. */
    onSessionExpired: () => void;
    fetchImpl?: typeof fetch;
    now?: () => number;
}

/** Fired when the session changes without a local sign-in/out call: it expired, or another window changed it. */
export interface SessionChange {
    signedIn: boolean;
}

type RefreshOutcome = 'ok' | 'expired' | 'unavailable';

/** `exp` of a JWT in epoch ms (payload decoded, signature not checked), or null. */
export function jwtExpiryMs(token: string): number | null {
    try {
        const payload = token.split('.')[1];
        if (!payload) return null;
        const exp = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).exp;
        return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : null;
    } catch {
        return null;
    }
}

export class TokenManager {
    private _tokens: StoredTokens | null = null;
    private _obtainedAt = 0;
    private _refreshInFlight: Promise<RefreshOutcome> | null = null;
    private _expiredNotified = false;
    private _ready: Promise<void>;
    /** Tail of the storage queue: reads and writes run one at a time so a reload can't undo a write. */
    private _io: Promise<unknown> = Promise.resolve();
    private readonly _changed = new vscode.EventEmitter<SessionChange>();
    private readonly _subscription: { dispose(): unknown };
    private readonly _fetch: typeof fetch;
    private readonly _now: () => number;

    public readonly onDidChangeSession = this._changed.event;

    constructor(private readonly _opts: TokenManagerOptions) {
        this._fetch = _opts.fetchImpl ?? ((...args) => fetch(...args));
        this._now = _opts.now ?? Date.now;
        this._subscription = _opts.secrets.onDidChange((e) => {
            if (e.key === STORAGE_KEY || e.key === LEGACY_KEY) {
                this._reload().catch(() => { });
            }
        });
        this._ready = this._reload(true).then(() => { }, () => { });
    }

    /** The backend's base URL for this request (the setting can change while VS Code runs). */
    private _base(): string {
        const url = this._opts.backendUrl;
        return typeof url === 'function' ? url() : url;
    }

    public dispose(): void {
        this._subscription.dispose();
        this._changed.dispose();
    }

    /** Resolves once the stored tokens have been read. */
    public ready(): Promise<void> {
        return this._ready;
    }

    /** True while tokens are held (even if the access token needs a refresh). */
    public get hasSession(): boolean {
        return this._tokens !== null;
    }

    // ─── Sign-in / sign-out ───────────────────────────────────────────────────

    /** Stores the tokens of a fresh sign-in and re-arms the expiry notification. */
    public async setSession(grant: TokenGrant): Promise<void> {
        await this._ready;
        this._expiredNotified = false;
        await this._persist({
            accessToken: grant.accessToken,
            refreshToken: grant.refreshToken,
            accessExpiresAt: this._expiryOf(grant.accessToken, grant.expiresIn),
        });
        await Promise.resolve(this._opts.secrets.delete(LEGACY_KEY)).catch(() => { });
    }

    /**
     * Ends the session: tells the backend to end the Keycloak session (best effort),
     * then clears the tokens whatever happened. No event, no notification: the caller
     * knows. Resolves `true` when the backend confirmed, `false` when it could not be
     * reached or refused (the caller tells the user), `null` with no session.
     */
    public async signOut(): Promise<boolean | null> {
        await this._ready;
        const refreshToken = this._tokens?.refreshToken;
        let revoked: boolean | null = null;
        if (refreshToken) {
            try {
                const res = await this._fetch(`${this._base()}/api/auth/logout`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ refreshToken }),
                    signal: AbortSignal.timeout(LOGOUT_TIMEOUT_MS),
                });
                await res.body?.cancel().catch(() => { });
                revoked = res.ok;
            } catch { revoked = false; }
        }
        await this._clear();
        return revoked;
    }

    // ─── Tokens ───────────────────────────────────────────────────────────────

    /**
     * A usable access token, refreshing first when it expires within 60 s.
     * @throws NotAuthenticatedError when signed out or the session really expired
     * @throws BackendUnavailableError when a needed refresh can't reach the backend
     */
    public async getAccessToken(): Promise<string> {
        await this._ready;
        const tokens = this._tokens;
        if (!tokens) throw new NotAuthenticatedError();

        const left = tokens.accessExpiresAt - this._now();
        if (left > REFRESH_MARGIN_MS) return tokens.accessToken;

        if (!tokens.refreshToken) {
            // Legacy secret (stored before refresh support): nothing to refresh with. Usable until it really expires.
            if (left > 0) return tokens.accessToken;
            await this._expire();
            throw new NotAuthenticatedError();
        }

        const outcome = await this._refresh();
        if (outcome === 'ok' && this._tokens) return this._tokens.accessToken;
        if (outcome === 'unavailable') {
            const current = this._tokens;
            // Still valid for now: carry on and refresh later.
            if (current && current.accessExpiresAt > this._now()) return current.accessToken;
            throw new BackendUnavailableError();
        }
        throw new NotAuthenticatedError();
    }

    /**
     * fetch() with `Authorization: Bearer`. A 401/403 triggers one refresh and one
     * retry of the same request; the retry's response is returned whatever it is.
     * Thrown errors besides the two below come straight from fetch (network, abort).
     * @throws NotAuthenticatedError / BackendUnavailableError (see getAccessToken)
     */
    public async authFetch(path: string, init: RequestInit = {}): Promise<Response> {
        const token = await this.getAccessToken();
        const first = await this._send(path, init, token);
        if (first.status !== 401 && first.status !== 403) return first;

        const outcome = await this._refreshAfterRejection(token);
        if (outcome === 'skip') return first;
        await first.body?.cancel().catch(() => { });
        if (outcome === 'expired') throw new NotAuthenticatedError();
        if (outcome === 'unavailable') throw new BackendUnavailableError();

        const fresh = this._tokens?.accessToken;
        if (!fresh) throw new NotAuthenticatedError();
        return this._send(path, init, fresh);
    }

    // ─── Refresh ──────────────────────────────────────────────────────────────

    private _send(path: string, init: RequestInit, token: string): Promise<Response> {
        const headers = new Headers(init.headers);
        headers.set('Authorization', `Bearer ${token}`);
        return this._fetch(`${this._base()}${path}`, { ...init, headers });
    }

    /**
     * The request using `usedToken` was rejected. `skip` = the rejection isn't about an
     * expired token (it was issued seconds ago), so the caller returns the response as is.
     */
    private async _refreshAfterRejection(usedToken: string): Promise<RefreshOutcome | 'skip'> {
        if (!this._tokens) return 'expired';
        if (this._tokens.accessToken === usedToken && this._now() - this._obtainedAt < FRESH_TOKEN_MS) {
            return 'skip';
        }
        // Another caller or window may already have replaced the token.
        if (this._tokens.accessToken !== usedToken) return 'ok';
        if (!this._tokens.refreshToken) {
            await this._expire();
            return 'expired';
        }
        return this._refresh();
    }

    /** Single-flight: everyone who needs a refresh shares one promise. */
    private _refresh(): Promise<RefreshOutcome> {
        if (!this._refreshInFlight) {
            this._refreshInFlight = this._doRefresh().finally(() => { this._refreshInFlight = null; });
        }
        return this._refreshInFlight;
    }

    private async _doRefresh(): Promise<RefreshOutcome> {
        // Another window may have refreshed already (or signed out): adopt its state first.
        const before = this._tokens?.accessToken;
        await this._reload();
        const tokens = this._tokens;
        if (!tokens) return 'expired';
        if (tokens.accessToken !== before) return 'ok';
        if (!tokens.refreshToken) {
            await this._expire();
            return 'expired';
        }

        const used = tokens.refreshToken;
        let res: Response;
        try {
            res = await this._fetch(`${this._base()}/api/auth/refresh`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify({ refreshToken: used }),
                signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
            });
        } catch {
            return 'unavailable';
        }

        let body: any;
        try {
            body = await res.json();
        } catch {
            body = undefined;
        }

        if (res.status === 200 && body && typeof body.accessToken === 'string') {
            await this._persist({
                accessToken: body.accessToken,
                // Keycloak may rotate the refresh token: keep whichever is newest.
                refreshToken: typeof body.refreshToken === 'string' ? body.refreshToken : used,
                accessExpiresAt: this._expiryOf(body.accessToken, Number(body.expiresIn)),
            });
            return 'ok';
        }

        if (res.status === 401 && body?.code === 'REFRESH_EXPIRED') {
            // A second window may have rotated the token while this one was using the old one.
            await this._reload();
            if (this._tokens && this._tokens.refreshToken !== used) return 'ok';
            await this._expire();
            return 'expired';
        }

        // AUTH_UNAVAILABLE (502), 429, 5xx, anything unexpected: keep the tokens.
        return 'unavailable';
    }

    // ─── State ────────────────────────────────────────────────────────────────

    private _expiryOf(accessToken: string, expiresInSeconds: number): number {
        const fromJwt = jwtExpiryMs(accessToken);
        if (fromJwt !== null) return fromJwt;
        return this._now() + (Number.isFinite(expiresInSeconds) ? expiresInSeconds : 0) * 1000;
    }

    /** Runs `task` after every earlier storage task has finished. Tasks must not call each other. */
    private _serial<T>(task: () => Promise<T>): Promise<T> {
        const run = this._io.then(task, task);
        this._io = run.catch(() => { });
        return run;
    }

    private _persist(tokens: StoredTokens): Promise<void> {
        return this._serial(async () => {
            this._tokens = tokens;
            this._obtainedAt = this._now();
            await this._opts.secrets.store(STORAGE_KEY, JSON.stringify(tokens));
        });
    }

    private _clear(): Promise<void> {
        return this._serial(async () => {
            this._tokens = null;
            await Promise.resolve(this._opts.secrets.delete(STORAGE_KEY)).catch(() => { });
            await Promise.resolve(this._opts.secrets.delete(LEGACY_KEY)).catch(() => { });
        });
    }

    /** The session is really over: clear, tell listeners, and notify the user once per sign-in. */
    private async _expire(): Promise<void> {
        if (!this._tokens) return;
        await this._clear();
        this._changed.fire({ signedIn: false });
        if (!this._expiredNotified) {
            this._expiredNotified = true;
            try { this._opts.onSessionExpired(); } catch { /* a failing notifier must not break the request */ }
        }
    }

    private async _readStored(): Promise<StoredTokens | null> {
        const raw = await Promise.resolve(this._opts.secrets.get(STORAGE_KEY)).catch(() => undefined);
        if (raw) {
            try {
                const parsed = JSON.parse(raw);
                if (typeof parsed?.accessToken === 'string' && typeof parsed.accessExpiresAt === 'number'
                    && (parsed.refreshToken === null || typeof parsed.refreshToken === 'string')) {
                    return { accessToken: parsed.accessToken, refreshToken: parsed.refreshToken, accessExpiresAt: parsed.accessExpiresAt };
                }
            } catch { /* corrupt: treat as signed out below */ }
            return null;
        }
        // Upgrade path: an access-token-only secret from before refresh support.
        const legacy = await Promise.resolve(this._opts.secrets.get(LEGACY_KEY)).catch(() => undefined);
        if (legacy) {
            return { accessToken: legacy, refreshToken: null, accessExpiresAt: jwtExpiryMs(legacy) ?? 0 };
        }
        return null;
    }

    /**
     * Re-reads SecretStorage (own writes read back identical: no state change, no event).
     * `silent` is the initial load: finding tokens at start-up is not a change.
     */
    private _reload(silent = false): Promise<void> {
        return this._serial(async () => {
            const stored = await this._readStored();
            const had = this._tokens !== null;
            this._tokens = stored;
            if (!silent && had !== (stored !== null)) {
                this._changed.fire({ signedIn: stored !== null });
            }
        });
    }
}
