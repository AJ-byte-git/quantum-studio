import * as vscode from 'vscode';
import * as http from 'http';
import * as net from 'net';

const BACKEND_URL = 'http://localhost:3000';
const SECRET_KEY = 'quantum-studio.access_token';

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
 * Login flow:
 *  1. Spin up a one-shot local HTTP callback server on a random available port.
 *  2. Open the browser to /api/auth/login?redirect=http://localhost:<port>/callback
 *  3. Backend (post Keycloak login) redirects browser to callback URL with ?token=<jwt>
 *  4. The local server picks up the token, closes itself, and stores the JWT.
 *  5. Validate the token against /api/auth/me (Bearer) to get the user profile.
 */
export class AuthService {
    private static _instance: AuthService;
    private _currentUser: AuthUser | null = null;
    private _secrets: vscode.SecretStorage | null = null;
    private _token: string | null = null;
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
        this._secrets = context.secrets;

        // Try stored token first
        const stored = await Promise.resolve(this._secrets.get(SECRET_KEY)).catch(() => null);
        if (stored) {
            this._token = stored;
            try {
                const user = await this._getMeWithBearer(stored);
                this._currentUser = user;
                this._onAuthChanged.fire(user);
                return user;
            } catch {
                await this._clearToken();
            }
        }

        return null;
    }

    // ─── Public API ───────────────────────────────────────────────────────────

    /**
     * Opens the Keycloak login page in the system browser via a local callback server.
     * After the user logs in, Keycloak -> backend -> redirects to our local server with the JWT.
     */
    public async login(): Promise<void> {
        const port = await this._getFreePort();
        const callbackUrl = `http://localhost:${port}/callback`;

        const token = await new Promise<string | null>((resolve) => {
            let resolved = false;

            const server = http.createServer((req, res) => {
                if (!req.url) { res.end(); return; }
                const url = new URL(req.url, `http://localhost:${port}`);
                const token = url.searchParams.get('token');

                // Respond with a nice success page
                res.writeHead(200, { 'Content-Type': 'text/html' });
                res.end(`<!DOCTYPE html><html><head><title>Quantum Studio</title>
                <style>body{font-family:system-ui;display:flex;flex-direction:column;align-items:center;
                justify-content:center;height:100vh;margin:0;background:#1e1e2e;color:#cdd6f4;}
                h1{font-size:2rem}</style></head><body>
                <h1>✅ Signed in!</h1><p>You can close this tab and return to VS Code.</p>
                <script>setTimeout(()=>window.close(),2000)</script>
                </body></html>`);

                if (token && !resolved) {
                    resolved = true;
                    server.close();
                    resolve(token);
                }
            });

            server.listen(port, 'localhost', () => {
                // Open the browser to backend login, telling it to redirect here after auth
                const loginUrl = `${BACKEND_URL}/api/auth/login?redirect=${encodeURIComponent(callbackUrl)}`;
                vscode.env.openExternal(vscode.Uri.parse(loginUrl));
            });

            // Timeout after 2 minutes
            setTimeout(() => {
                if (!resolved) {
                    resolved = true;
                    server.close();
                    resolve(null);
                }
            }, 120_000);
        });

        if (token) {
            this._token = token;
            if (this._secrets) {
                await this._secrets.store(SECRET_KEY, token);
            }
            try {
                const user = await this._getMeWithBearer(token);
                this._currentUser = user;
                this._onAuthChanged.fire(user);
                vscode.window.showInformationMessage(`✅ Signed in as ${user.name || user.preferredUsername}`);
            } catch {
                vscode.window.showErrorMessage('Signed in but failed to fetch user profile. Token may be invalid.');
            }
        } else {
            vscode.window.showWarningMessage('Sign-in cancelled or timed out (2 min).');
        }
    }

    /**
     * Clears the stored token and fires the auth changed event.
     */
    public async logout(): Promise<void> {
        const logoutUrl = `${BACKEND_URL}/api/auth/logout`;
        await vscode.env.openExternal(vscode.Uri.parse(logoutUrl));
        await this._clearToken();
        this._currentUser = null;
        this._onAuthChanged.fire(null);
        vscode.window.showInformationMessage('Signed out of Quantum Studio.');
    }

    /**
     * Validates current token against the backend. Returns null if not authenticated.
     */
    public async getStatus(): Promise<AuthUser | null> {
        if (!this._token) {
            this._currentUser = null;
            return null;
        }
        try {
            const user = await this._getMeWithBearer(this._token);
            this._currentUser = user;
            return user;
        } catch {
            this._currentUser = null;
            return null;
        }
    }

    /** Synchronously returns cached user — no network call. */
    public get currentUser(): AuthUser | null {
        return this._currentUser;
    }

    /** Performs an authenticated GET using the Bearer token. */
    public async authenticatedGet(path: string): Promise<unknown> {
        if (!this._token) throw new Error('Not authenticated');
        return this._getWithHeaders(path, {
            'Authorization': `Bearer ${this._token}`,
            'Accept': 'application/json',
        });
    }

    // ─── Private helpers ──────────────────────────────────────────────────────

    private async _getMeWithBearer(token: string): Promise<AuthUser> {
        const data = await this._getWithHeaders('/api/auth/me', {
            'Authorization': `Bearer ${token}`,
            'Accept': 'application/json',
        });
        return data as AuthUser;
    }

    private async _clearToken(): Promise<void> {
        this._token = null;
        if (this._secrets) {
            await Promise.resolve(this._secrets.delete(SECRET_KEY)).catch(() => { });
        }
    }

    private _getWithHeaders(path: string, headers: Record<string, string>): Promise<unknown> {
        return new Promise((resolve, reject) => {
            const req = http.request(
                { hostname: 'localhost', port: 3000, path, method: 'GET', headers },
                (res) => {
                    let body = '';
                    res.on('data', (c) => (body += c));
                    res.on('end', () => {
                        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
                            try { resolve(JSON.parse(body)); } catch { resolve({}); }
                        } else {
                            reject(new Error(`HTTP ${res.statusCode}: ${body}`));
                        }
                    });
                }
            );
            req.on('error', reject);
            req.end();
        });
    }

    /** Find a free port on localhost. */
    private _getFreePort(): Promise<number> {
        return new Promise((resolve, reject) => {
            const srv = net.createServer();
            srv.listen(0, 'localhost', () => {
                const port = (srv.address() as net.AddressInfo).port;
                srv.close(() => resolve(port));
            });
            srv.on('error', reject);
        });
    }
}
