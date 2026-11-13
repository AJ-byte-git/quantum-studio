import * as http from 'http';
import * as net from 'net';
import { randomBytes, timingSafeEqual } from 'crypto';

/**
 * The one-shot local HTTP server that receives the browser redirect at the end of
 * sign-in (V2-AUTH).
 *
 * - Listens on 127.0.0.1 only, on a random port.
 * - Answers only `GET /callback/<random secret>`; any other path or method gets 404
 *   and is ignored, so a stray local request can't complete or cancel a sign-in.
 * - The backend hands back `nonce` (chosen here) with the one-time `code`; a request
 *   with a different nonce is ignored too.
 * - The URL only ever carries a one-time `code` (never a token). The extension then
 *   POSTs it to /api/auth/exchange.
 */

export type CallbackResult =
    | { kind: 'code'; code: string }
    | { kind: 'error' }          // the user cancelled or the backend/Keycloak refused
    | { kind: 'timeout' };

export interface CallbackServer {
    /** `http://127.0.0.1:<port>/callback/<secret>` — what `/api/auth/login?redirect=` gets. */
    readonly redirectUrl: string;
    /** Random value the backend must echo back as `nonce`. */
    readonly nonce: string;
    /** Settles once, on the first valid callback or on timeout. */
    readonly result: Promise<CallbackResult>;
    /** Stops listening (safe to call more than once). */
    close(): void;
}

const SUCCESS_PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Quantum Studio</title>
<style>body{font-family:system-ui;display:flex;flex-direction:column;align-items:center;
justify-content:center;height:100vh;margin:0;background:#1e1e2e;color:#cdd6f4;}
h1{font-size:2rem}</style></head><body>
<h1>✅ Signed in!</h1><p>You can close this tab and return to VS Code.</p>
<script>history.replaceState(null,'',location.pathname);setTimeout(()=>window.close(),2000)</script>
</body></html>`;

const FAILURE_PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Quantum Studio</title>
<style>body{font-family:system-ui;display:flex;flex-direction:column;align-items:center;
justify-content:center;height:100vh;margin:0;background:#1e1e2e;color:#cdd6f4;}
h1{font-size:2rem}</style></head><body>
<h1>Sign-in failed</h1><p>Return to VS Code and try again.</p>
<script>history.replaceState(null,'',location.pathname)</script>
</body></html>`;

const PAGE_HEADERS = {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'Connection': 'close',
};

function sameString(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

export function startCallbackServer(timeoutMs = 120_000): Promise<CallbackServer> {
    const pathSecret = randomBytes(24).toString('base64url');
    const nonce = randomBytes(24).toString('base64url');
    const callbackPath = `/callback/${pathSecret}`;

    let settle!: (r: CallbackResult) => void;
    const result = new Promise<CallbackResult>((resolve) => { settle = resolve; });
    let settled = false;

    const server = http.createServer((req, res) => {
        let url: URL;
        try {
            url = new URL(req.url ?? '/', 'http://127.0.0.1');
        } catch {
            res.writeHead(404, { Connection: 'close' }).end();
            return;
        }
        if (req.method !== 'GET' || !sameString(url.pathname, callbackPath)) {
            res.writeHead(404, { Connection: 'close' }).end();
            return;
        }
        const echoed = url.searchParams.get('nonce');
        if (echoed !== nonce) {
            res.writeHead(404, { Connection: 'close' }).end();
            return;
        }

        const code = url.searchParams.get('code');
        const failed = url.searchParams.has('error') || !code;
        res.writeHead(failed ? 400 : 200, PAGE_HEADERS).end(failed ? FAILURE_PAGE : SUCCESS_PAGE);

        if (!settled) {
            settled = true;
            settle(failed ? { kind: 'error' } : { kind: 'code', code: code! });
            close();
        }
    });

    let timer: NodeJS.Timeout | undefined;
    function close(): void {
        if (timer) { clearTimeout(timer); timer = undefined; }
        if (server.listening) {
            server.close();
            server.closeAllConnections?.();
        }
    }

    return new Promise<CallbackServer>((resolve, reject) => {
        server.once('error', reject);
        // Port 0 lets the OS choose: no check-then-bind race.
        server.listen(0, '127.0.0.1', () => {
            server.off('error', reject);
            const port = (server.address() as net.AddressInfo).port;
            timer = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    settle({ kind: 'timeout' });
                }
                close();
            }, timeoutMs);
            resolve({
                redirectUrl: `http://127.0.0.1:${port}${callbackPath}`,
                nonce,
                result,
                close,
            });
        });
    });
}
