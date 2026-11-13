'use strict';
/** TokenManager (refresh, single-flight, retry, expiry, multi-window, upgrade path) and the sign-in callback server (V2-AUTH). */
const assert = require('assert');
const http = require('http');
const path = require('path');
const { install } = require('./vscode-stub');

install();
const OUT = path.join(__dirname, '..', '..', 'out', 'services');
const { TokenManager, NotAuthenticatedError, BackendUnavailableError } = require(path.join(OUT, 'TokenManager.js'));
const { startCallbackServer } = require(path.join(OUT, 'LoginCallbackServer.js'));

const NEW_KEY = 'quantum-studio.tokens';
const LEGACY_KEY = 'quantum-studio.access_token';
const T0 = 1_700_000_000_000;
const tick = () => new Promise(resolve => setImmediate(resolve));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** A JWT-shaped string whose payload carries `exp` (seconds). No signature: the extension never checks it. */
const jwt = (expMs, tag = 'a') =>
    `h.${Buffer.from(JSON.stringify({ exp: Math.floor(expMs / 1000), tag })).toString('base64url')}.s`;

/** SecretStorage shared by several "windows"; every change notifies every window, as VS Code does. */
function makeStore() {
    const data = new Map();
    const listeners = new Set();
    const notify = key => setImmediate(() => listeners.forEach(l => l({ key })));
    return {
        data,
        secrets() {
            return {
                async get(k) { return data.get(k); },
                async store(k, v) { data.set(k, v); notify(k); },
                async delete(k) { if (data.delete(k)) notify(k); },
                onDidChange(listener) { listeners.add(listener); return { dispose() { listeners.delete(listener); } }; },
            };
        },
    };
}

/** A scripted backend: `fetch` for TokenManager. */
function makeBackend() {
    const b = {
        refreshCalls: [], apiCalls: [], logoutCalls: [],
        refreshDelayMs: 0,
        refresh: null,        // (refreshToken) => { status, body } | 'network'
        api: null,            // (path, bearer) => status
        logout: () => ({ status: 204 }),
    };
    const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    b.fetch = async (url, init = {}) => {
        const p = new URL(url).pathname;
        const body = init.body ? JSON.parse(init.body) : {};
        if (p === '/api/auth/refresh') {
            b.refreshCalls.push(body.refreshToken);
            if (b.refreshDelayMs) await sleep(b.refreshDelayMs);
            const out = b.refresh(body.refreshToken);
            if (out === 'network') throw new TypeError('fetch failed');
            return json(out.status, out.body);
        }
        if (p === '/api/auth/logout') {
            b.logoutCalls.push(body.refreshToken);
            const out = b.logout();
            if (out === 'network') throw new TypeError('fetch failed');
            return json(out.status, out.body);
        }
        const bearer = (new Headers(init.headers).get('Authorization') || '').replace(/^Bearer /, '');
        b.apiCalls.push({ path: p, bearer, method: init.method, headers: new Headers(init.headers), body: init.body });
        return json(b.api(p, bearer), { ok: true });
    };
    return b;
}

/** A TokenManager over `store` with a controllable clock and a counting notifier. */
function makeManager(store, backend, clock) {
    const m = { notified: 0, changes: [] };
    m.tm = new TokenManager({
        secrets: store.secrets(),
        backendUrl: 'http://backend.test',
        fetchImpl: backend.fetch,
        now: () => clock.now,
        onSessionExpired: () => { m.notified++; },
    });
    m.tm.onDidChangeSession(c => m.changes.push(c.signedIn));
    return m;
}

const grant = (accessExpMs, tag = 'a', refreshToken = 'R1') => ({ accessToken: jwt(accessExpMs, tag), refreshToken, expiresIn: 300 });
const okRefresh = (tag, exp, refreshToken) => ({ status: 200, body: { accessToken: jwt(exp, tag), refreshToken, expiresIn: 300, refreshExpiresIn: 2592000 } });
const expired = () => ({ status: 401, body: { status: 'fail', code: 'REFRESH_EXPIRED' } });
const unavailable = () => ({ status: 502, body: { status: 'fail', code: 'AUTH_UNAVAILABLE' } });

/** Set up a signed-in manager whose access token expires at clock.now + `leftMs`. */
async function signedIn(leftMs = 300_000) {
    const store = makeStore();
    const backend = makeBackend();
    const clock = { now: T0 };
    const m = makeManager(store, backend, clock);
    await m.tm.setSession(grant(T0 + leftMs, 'first'));
    return { store, backend, clock, m, tm: m.tm };
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ── proactive refresh ───────────────────────────────────────────────────────
test('auth: a token with plenty of life left is used as is', async () => {
    const { backend, tm } = await signedIn(120_000);
    backend.refresh = () => { throw new Error('must not refresh'); };
    assert.strictEqual(await tm.getAccessToken(), jwtOf('first', T0 + 120_000));
    assert.strictEqual(backend.refreshCalls.length, 0);
});

function jwtOf(tag, exp) { return jwt(exp, tag); }

test('auth: proactive refresh when the token expires within 60 s', async () => {
    const { store, backend, clock, tm } = await signedIn(30_000);
    backend.refresh = () => okRefresh('second', clock.now + 300_000, 'R1');
    const token = await tm.getAccessToken();
    assert.strictEqual(token, jwt(clock.now + 300_000, 'second'));
    assert.strictEqual(backend.refreshCalls.length, 1);
    assert.deepStrictEqual(backend.refreshCalls, ['R1']);
    assert.strictEqual(JSON.parse(store.data.get(NEW_KEY)).accessToken, token, 'stored in SecretStorage');
    // The new token has 300 s left: no second refresh.
    await tm.getAccessToken();
    assert.strictEqual(backend.refreshCalls.length, 1);
});

// ── single flight ───────────────────────────────────────────────────────────
test('auth: 5 concurrent callers share one refresh', async () => {
    const { backend, clock, tm } = await signedIn(10_000);
    backend.refreshDelayMs = 20;
    backend.refresh = () => okRefresh('second', clock.now + 300_000, 'R1');
    backend.api = (p, bearer) => (bearer === jwt(clock.now + 300_000, 'second') ? 200 : 403);
    const results = await Promise.all([
        tm.getAccessToken(), tm.getAccessToken(), tm.getAccessToken(),
        tm.authFetch('/api/x').then(r => r.status), tm.authFetch('/api/y').then(r => r.status),
    ]);
    assert.strictEqual(backend.refreshCalls.length, 1, 'one refresh for five callers');
    assert.strictEqual(results[0], results[1]);
    assert.deepStrictEqual(results.slice(3), [200, 200]);
});

// ── reactive 401/403 ────────────────────────────────────────────────────────
test('auth: a 403 triggers one refresh and one retry', async () => {
    const { backend, clock, tm } = await signedIn(200_000);
    clock.now += 100_000;                                   // well past "just issued"
    const fresh = jwt(clock.now + 300_000, 'second');
    backend.refresh = () => okRefresh('second', clock.now + 300_000, 'R1');
    backend.api = (p, bearer) => (bearer === fresh ? 200 : 403);
    const res = await tm.authFetch('/api/circuit/extract', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"a":1}' });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(backend.refreshCalls.length, 1);
    assert.strictEqual(backend.apiCalls.length, 2, 'original + one retry');
    assert.strictEqual(backend.apiCalls[1].bearer, fresh);
    assert.strictEqual(backend.apiCalls[1].body, '{"a":1}', 'the retry resends the body');
    assert.strictEqual(backend.apiCalls[1].headers.get('Content-Type'), 'application/json');
});

test('auth: a request that keeps failing is retried once, never looped', async () => {
    const { backend, clock, tm } = await signedIn(200_000);
    clock.now += 100_000;
    backend.refresh = () => okRefresh('second', clock.now + 300_000, 'R1');
    backend.api = () => 403;
    const res = await tm.authFetch('/api/x');
    assert.strictEqual(res.status, 403, 'the retry response is handed back');
    assert.strictEqual(backend.refreshCalls.length, 1);
    assert.strictEqual(backend.apiCalls.length, 2);
    assert.ok(tm.hasSession, 'a persistent 403 is not a sign-out');
});

test('auth: a 403 right after the token was issued does not refresh', async () => {
    const { backend, tm } = await signedIn(300_000);
    backend.api = () => 403;
    backend.refresh = () => { throw new Error('must not refresh'); };
    const res = await tm.authFetch('/api/x');
    assert.strictEqual(res.status, 403);
    assert.strictEqual(backend.apiCalls.length, 1);
});

test('auth: 401 and 403 both count', async () => {
    const { backend, clock, tm } = await signedIn(200_000);
    clock.now += 100_000;
    backend.refresh = () => okRefresh('second', clock.now + 300_000, 'R1');
    backend.api = (p, bearer) => (bearer === jwt(clock.now + 300_000, 'second') ? 200 : 401);
    assert.strictEqual((await tm.authFetch('/api/x')).status, 200);
});

// ── real expiry ─────────────────────────────────────────────────────────────
test('auth: REFRESH_EXPIRED signs out with exactly one notification', async () => {
    const { store, backend, clock, m, tm } = await signedIn(10_000);
    backend.refresh = () => expired();
    backend.api = () => 403;

    // Several requests fail at once (and again afterwards): still one notification.
    const outcomes = await Promise.allSettled([
        tm.authFetch('/api/a'), tm.authFetch('/api/b'), tm.getAccessToken(), tm.authFetch('/api/c'), tm.getAccessToken(),
    ]);
    for (const o of outcomes) {
        assert.strictEqual(o.status, 'rejected');
        assert.ok(o.reason instanceof NotAuthenticatedError, String(o.reason));
    }
    await assert.rejects(() => tm.authFetch('/api/later'), NotAuthenticatedError);
    await tick();
    assert.strictEqual(m.notified, 1, 'one notification');
    assert.strictEqual(tm.hasSession, false);
    assert.deepStrictEqual(m.changes, [false], 'one auth-changed event');
    assert.strictEqual(store.data.has(NEW_KEY), false);
    assert.strictEqual(store.data.has(LEGACY_KEY), false);
    assert.strictEqual(backend.refreshCalls.length, 1);
    void clock;
});

test('auth: the next sign-in re-arms the expiry notification', async () => {
    const { backend, clock, m, tm } = await signedIn(10_000);
    backend.refresh = () => expired();
    await assert.rejects(() => tm.getAccessToken(), NotAuthenticatedError);
    assert.strictEqual(m.notified, 1);

    await tm.setSession(grant(clock.now + 10_000, 'again', 'R9'));
    await assert.rejects(() => tm.getAccessToken(), NotAuthenticatedError);
    assert.strictEqual(m.notified, 2);
});

// ── not signed out ──────────────────────────────────────────────────────────
test('auth: AUTH_UNAVAILABLE, a network error or a 5xx keep the user signed in', async () => {
    for (const down of [unavailable, () => 'network', () => ({ status: 500, body: undefined }), () => ({ status: 429, body: {} })]) {
        const { store, backend, clock, m, tm } = await signedIn(200_000);
        clock.now += 150_000;                                // expired by 50_000 ms... still 50 s left? no: 200_000-150_000 = 50 s left
        backend.refresh = down;
        // 50 s left (< 60): refresh attempted, fails, the still-valid token is used.
        const stillValid = await tm.getAccessToken();
        assert.strictEqual(stillValid, jwt(T0 + 200_000, 'first'));

        // Past expiry: a normal "backend unavailable" error, tokens kept.
        clock.now += 100_000;
        await assert.rejects(() => tm.getAccessToken(), BackendUnavailableError);
        backend.api = () => 403;
        await assert.rejects(() => tm.authFetch('/api/x'), BackendUnavailableError);
        assert.ok(tm.hasSession, 'still signed in');
        assert.ok(store.data.has(NEW_KEY), 'tokens kept');
        assert.strictEqual(m.notified, 0, 'no expiry notification');
        assert.deepStrictEqual(m.changes, []);

        // The backend comes back: the next call recovers.
        backend.refresh = () => okRefresh('back', clock.now + 300_000, 'R1');
        assert.strictEqual(await tm.getAccessToken(), jwt(clock.now + 300_000, 'back'));
    }
});

// ── rotation ────────────────────────────────────────────────────────────────
test('auth: a rotated refresh token is stored and used next time', async () => {
    const { store, backend, clock, tm } = await signedIn(10_000);
    backend.refresh = rt => (rt === 'R1' ? okRefresh('second', clock.now + 20_000, 'R2') : okRefresh('third', clock.now + 300_000, 'R3'));
    await tm.getAccessToken();
    assert.strictEqual(JSON.parse(store.data.get(NEW_KEY)).refreshToken, 'R2');
    clock.now += 15_000;
    await tm.getAccessToken();                                // 5 s left: refresh again, with R2
    assert.deepStrictEqual(backend.refreshCalls, ['R1', 'R2']);
    assert.strictEqual(JSON.parse(store.data.get(NEW_KEY)).refreshToken, 'R3');
});

// ── several windows ─────────────────────────────────────────────────────────
test('auth: a refresh in one window updates the other', async () => {
    const store = makeStore();
    const backend = makeBackend();
    const clock = { now: T0 };
    const a = makeManager(store, backend, clock);
    await a.tm.setSession(grant(T0 + 30_000, 'first'));
    const b = makeManager(store, backend, clock);
    await b.tm.ready();
    assert.ok(b.tm.hasSession, 'window B sees the session');

    backend.refresh = () => okRefresh('second', clock.now + 300_000, 'R1');
    await a.tm.getAccessToken();
    await tick(); await tick();
    assert.strictEqual(await b.tm.getAccessToken(), jwt(clock.now + 300_000, 'second'));
    assert.strictEqual(backend.refreshCalls.length, 1, 'B did not refresh again');
});

test('auth: signing out in one window signs out the other, without a notification', async () => {
    const store = makeStore();
    const backend = makeBackend();
    const clock = { now: T0 };
    const a = makeManager(store, backend, clock);
    await a.tm.setSession(grant(T0 + 300_000));
    const b = makeManager(store, backend, clock);
    await b.tm.ready();
    await tick();

    await a.tm.signOut();
    await tick(); await tick();
    assert.strictEqual(b.tm.hasSession, false);
    assert.deepStrictEqual(b.changes, [false]);
    assert.strictEqual(b.notified, 0);
    assert.strictEqual(a.notified, 0);
    assert.deepStrictEqual(backend.logoutCalls, ['R1']);
});

test('auth: signing in in one window signs in the other', async () => {
    const store = makeStore();
    const backend = makeBackend();
    const clock = { now: T0 };
    const a = makeManager(store, backend, clock);
    const b = makeManager(store, backend, clock);
    await b.tm.ready();
    assert.strictEqual(b.tm.hasSession, false);
    await a.tm.setSession(grant(T0 + 300_000));
    await tick(); await tick();
    assert.strictEqual(b.tm.hasSession, true);
    assert.deepStrictEqual(b.changes, [true]);
    assert.deepStrictEqual(a.changes, [], 'the window that signed in is told by its caller, not by an event');
});

test('auth: when another window already rotated the refresh token, this window adopts it instead of signing out', async () => {
    const store = makeStore();
    const backend = makeBackend();
    const clock = { now: T0 };
    const b = makeManager(store, backend, clock);
    await b.tm.setSession(grant(T0 + 10_000, 'first', 'R1'));
    // While B's refresh is on the wire, window A rotates R1 -> R2 and Keycloak revokes R1.
    backend.refresh = rt => {
        assert.strictEqual(rt, 'R1');
        store.data.set(NEW_KEY, JSON.stringify({ accessToken: jwt(clock.now + 300_000, 'fromA'), refreshToken: 'R2', accessExpiresAt: clock.now + 300_000 }));
        return expired();
    };
    const token = await b.tm.getAccessToken();
    assert.strictEqual(token, jwt(clock.now + 300_000, 'fromA'));
    assert.ok(b.tm.hasSession);
    assert.strictEqual(b.notified, 0);
});

// ── upgrade path ────────────────────────────────────────────────────────────
test('auth: an old access-token-only secret works until it expires, then signs out once', async () => {
    const store = makeStore();
    const backend = makeBackend();
    const clock = { now: T0 };
    store.data.set(LEGACY_KEY, jwt(T0 + 200_000, 'old'));
    const m = makeManager(store, backend, clock);
    await m.tm.ready();
    assert.ok(m.tm.hasSession);
    assert.strictEqual(await m.tm.getAccessToken(), jwt(T0 + 200_000, 'old'));
    clock.now += 160_000;                                      // 40 s left, and nothing to refresh with
    assert.strictEqual(await m.tm.getAccessToken(), jwt(T0 + 200_000, 'old'));
    assert.strictEqual(backend.refreshCalls.length, 0);

    clock.now += 100_000;                                      // expired
    await assert.rejects(() => m.tm.getAccessToken(), NotAuthenticatedError);
    assert.strictEqual(m.notified, 1);
    assert.strictEqual(store.data.has(LEGACY_KEY), false, 'the old secret is removed');
    assert.strictEqual(backend.refreshCalls.length, 0);
});

test('auth: an old secret that gets a 403 is signed out once, without a refresh attempt or a crash', async () => {
    const store = makeStore();
    const backend = makeBackend();
    const clock = { now: T0 };
    store.data.set(LEGACY_KEY, 'not-even-a-jwt');
    clock.now = T0;
    const m = makeManager(store, backend, clock);
    backend.api = () => 403;
    clock.now += 100_000;
    // exp unknown -> treated as expired right away
    await assert.rejects(() => m.tm.authFetch('/api/x'), NotAuthenticatedError);
    await assert.rejects(() => m.tm.authFetch('/api/x'), NotAuthenticatedError);
    assert.strictEqual(m.notified, 1);
    assert.strictEqual(backend.refreshCalls.length, 0);

    // Valid-looking old token, rejected by the server.
    store.data.set(LEGACY_KEY, jwt(clock.now + 300_000, 'old'));
    const m2 = makeManager(store, backend, clock);
    await m2.tm.ready();
    clock.now += 50_000;
    await assert.rejects(() => m2.tm.authFetch('/api/x'), NotAuthenticatedError);
    assert.strictEqual(m2.notified, 1);
    assert.strictEqual(store.data.has(LEGACY_KEY), false);
});

test('auth: corrupt stored tokens mean signed out, not a crash', async () => {
    const store = makeStore();
    store.data.set(NEW_KEY, '{not json');
    const m = makeManager(store, makeBackend(), { now: T0 });
    await m.tm.ready();
    assert.strictEqual(m.tm.hasSession, false);
    await assert.rejects(() => m.tm.getAccessToken(), NotAuthenticatedError);
    assert.strictEqual(m.notified, 0, 'nothing to expire');
});

// ── sign out ────────────────────────────────────────────────────────────────
test('auth: sign out tells the backend, and clears locally even when that fails', async () => {
    const { store, backend, m, tm } = await signedIn();
    backend.logout = () => 'network';
    await tm.signOut();
    assert.deepStrictEqual(backend.logoutCalls, ['R1']);
    assert.strictEqual(tm.hasSession, false);
    assert.strictEqual(store.data.size, 0);
    assert.strictEqual(m.notified, 0);
});

test('auth: the Authorization header is the only thing the helper adds', async () => {
    const { backend, tm } = await signedIn();
    backend.api = () => 200;
    await tm.authFetch('/api/ping', { method: 'DELETE', headers: { Accept: 'application/json' } });
    const call = backend.apiCalls[0];
    assert.strictEqual(call.method, 'DELETE');
    assert.strictEqual(call.headers.get('Accept'), 'application/json');
    assert.ok(call.bearer.length > 0, 'the token was sent as a Bearer header');
});

// ── callback server ─────────────────────────────────────────────────────────
function request(url, { method = 'GET' } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request(url, { method, agent: false }, res => {
            let body = '';
            res.on('data', c => (body += c));
            res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
        });
        req.on('error', reject);
        req.end();
    });
}

test('auth: the callback server listens on 127.0.0.1 with a random path secret', async () => {
    const s = await startCallbackServer(5_000);
    const s2 = await startCallbackServer(5_000);
    try {
        const url = new URL(s.redirectUrl);
        assert.strictEqual(url.protocol, 'http:');
        assert.strictEqual(url.hostname, '127.0.0.1');
        assert.ok(url.port && Number(url.port) > 0);
        assert.match(url.pathname, /^\/callback\/[A-Za-z0-9_-]{20,}$/);
        assert.notStrictEqual(url.pathname, new URL(s2.redirectUrl).pathname);
        assert.ok(Buffer.from(s.nonce, 'base64url').length >= 16);
    } finally { s.close(); s2.close(); }
});

test('auth: the callback server ignores requests on any other path, method or nonce', async () => {
    const s = await startCallbackServer(5_000);
    try {
        const url = new URL(s.redirectUrl);
        const origin = url.origin;
        let settled = false;
        s.result.then(() => { settled = true; });

        for (const bad of [
            `${origin}/callback?code=abc&nonce=${s.nonce}`,
            `${origin}/callback/wrong?code=abc&nonce=${s.nonce}`,
            `${origin}/?code=abc&nonce=${s.nonce}`,
            `${origin}/token?token=eyJ&code=abc`,
            `${origin}${url.pathname}/extra?code=abc&nonce=${s.nonce}`,
            `${origin}${url.pathname}?code=abc`,                          // right path, no nonce
            `${origin}${url.pathname}?code=abc&nonce=wrong`,              // right path, wrong nonce
            `${origin}${url.pathname}?error=login_failed&nonce=wrong`,    // a stray request can't cancel it either
        ]) {
            const res = await request(bad);
            assert.strictEqual(res.status, 404, bad);
        }
        assert.strictEqual((await request(`${origin}${url.pathname}?code=abc&nonce=${s.nonce}`, { method: 'POST' })).status, 404);
        await tick();
        assert.strictEqual(settled, false, 'nothing above completed the sign-in');

        const ok = await request(`${origin}${url.pathname}?code=the-one-time-code&nonce=${s.nonce}`);
        assert.strictEqual(ok.status, 200);
        assert.strictEqual(ok.headers['referrer-policy'], 'no-referrer');
        assert.deepStrictEqual(await s.result, { kind: 'code', code: 'the-one-time-code' });
    } finally { s.close(); }
});

test('auth: the callback server reports a refused sign-in and a timeout', async () => {
    const s = await startCallbackServer(5_000);
    const url = new URL(s.redirectUrl);
    const res = await request(`${url.origin}${url.pathname}?error=login_failed&nonce=${s.nonce}`);
    assert.strictEqual(res.status, 400);
    assert.deepStrictEqual(await s.result, { kind: 'error' });
    s.close();

    const slow = await startCallbackServer(30);
    assert.deepStrictEqual(await slow.result, { kind: 'timeout' });
    await assert.rejects(() => request(slow.redirectUrl), /ECONNREFUSED|ECONNRESET/, 'the port is closed after the timeout');
});

module.exports = tests;
