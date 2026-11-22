'use strict';
/**
 * The extension settings (quantumStudio.backendUrl, quantumStudio.timeouts.*), the timeout layering warning,
 * every request following the URL setting without a reload (TokenManager, AuthService login/exchange, the circuit
 * endpoints), and the error texts shown to the user (HttpStatusError, describeError, sign-out warning).
 */
const assert = require('assert');
const path = require('path');
const { install } = require('./vscode-stub');

const vscode = install();
const OUT = path.join(__dirname, '..', '..', 'out', 'services');
const C = require(path.join(OUT, 'ExtensionConfig.js'));
const { TokenManager } = require(path.join(OUT, 'TokenManager.js'));
const { AuthService, HttpStatusError, NotAuthenticatedError, BackendUnavailableError } = require(path.join(OUT, 'AuthService.js'));
const { describeError, errorText } = require(path.join(OUT, 'UserErrors.js'));
const { CircuitExtractorService } = require(path.join(OUT, 'CircuitExtractorService.js'));

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const settings = vscode.__settings;
const KEYS = ['backendUrl', 'timeouts.extractMs', 'timeouts.analyzeMs'];
const clearSettings = () => KEYS.forEach(k => delete settings[k]);
const warnings = () => vscode.window.messages.filter(m => m.level === 'warning').map(m => m.message);
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// ── URL and timeout validation ─────────────────────────────────────────────

test('config: backendUrl accepts http(s)://host[:port], trims slashes, rejects paths, queries and credentials', () => {
    const ok = (raw, url) => assert.deepStrictEqual(C.normalizeBackendUrl(raw), { ok: true, url }, String(raw));
    ok('http://localhost:3000', 'http://localhost:3000');
    ok('http://localhost:3000/', 'http://localhost:3000');
    ok('  https://api.example.com//  ', 'https://api.example.com');
    ok('http://127.0.0.1:8080', 'http://127.0.0.1:8080');
    ok('http://[::1]:3000', 'http://[::1]:3000');
    ok('HTTP://LOCALHOST:3000', 'http://localhost:3000');
    for (const bad of ['', '   ', 'localhost:3000', 'ftp://host', 'http://host/api', 'http://host:3000/api/', 'http://host?x=1',
        'http://host/?x=1', 'http://host#frag', 'http://user:pw@host', 'javascript:alert(1)', 'http://', 42, null, undefined]) {
        assert.strictEqual(C.normalizeBackendUrl(bad).ok, false, `rejects ${JSON.stringify(bad)}`);
    }
});

test('config: defaults equal the values used before these settings existed; invalid timeouts fall back', () => {
    clearSettings();
    assert.strictEqual(C.backendUrl(), 'http://localhost:3000');
    assert.strictEqual(C.extractTimeoutMs(), 10_000);
    assert.strictEqual(C.analyzeTimeoutMs(), 30_000);
    settings['timeouts.extractMs'] = 15_000;
    settings['timeouts.analyzeMs'] = 60_000;
    assert.strictEqual(C.extractTimeoutMs(), 15_000);
    assert.strictEqual(C.analyzeTimeoutMs(), 60_000);
    for (const bad of [0, 999, -5, 1.5, 'abc', 10_000_000, null]) {
        settings['timeouts.extractMs'] = bad;
        assert.strictEqual(C.extractTimeoutMs(), 10_000, `extractMs ${bad}`);
    }
    clearSettings();
});

test('config: an invalid backendUrl falls back to the default and warns once per value', () => {
    clearSettings();
    vscode.window.messages.length = 0;
    settings.backendUrl = 'http://host/with/path';
    assert.strictEqual(C.backendUrl(), 'http://localhost:3000');
    assert.strictEqual(C.backendUrl(), 'http://localhost:3000');
    assert.strictEqual(warnings().length, 1);
    assert.match(warnings()[0], /quantumStudio\.backendUrl.*not valid: it must not have a path/);
    settings.backendUrl = 'https://qs.example.org:8443/';
    assert.strictEqual(C.backendUrl(), 'https://qs.example.org:8443');
    clearSettings();
});

test('config: onDidChange reports which group changed; other settings are ignored', () => {
    const seen = [];
    const sub = C.onDidChange(c => seen.push(c));
    const fire = keys => vscode.workspace.onDidChangeConfiguration.fire({ affectsConfiguration: k => keys.includes(k) });
    fire(['quantumStudio.backendUrl']);
    fire(['quantumStudio.timeouts.analyzeMs']);
    fire(['quantumStudio.canvas.lineHints']);
    sub.dispose();
    assert.deepStrictEqual(seen, [{ backendUrl: true, timeouts: false }, { backendUrl: false, timeouts: true }]);
});

// ── Every request follows the setting (no reload) ──────────────────────────

test('config: TokenManager reads the URL on every request (a function), so a changed setting applies at once', async () => {
    clearSettings();
    const urls = [];
    const fetchImpl = async (url) => { urls.push(url); return json(200, {}); };
    const secrets = { data: new Map(), async get(k) { return this.data.get(k); }, async store(k, v) { this.data.set(k, v); }, async delete(k) { this.data.delete(k); }, onDidChange: () => ({ dispose() { } }) };
    const tm = new TokenManager({ secrets, backendUrl: C.backendUrl, fetchImpl, onSessionExpired() { } });
    await tm.setSession({ accessToken: 'h.' + Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url') + '.s', refreshToken: 'R', expiresIn: 3600 });
    await tm.authFetch('/api/one');
    settings.backendUrl = 'http://other-host:4000/';
    await tm.authFetch('/api/two');
    assert.deepStrictEqual(urls, ['http://localhost:3000/api/one', 'http://other-host:4000/api/two']);
    const revoked = await tm.signOut();
    assert.strictEqual(urls[2], 'http://other-host:4000/api/auth/logout');
    assert.strictEqual(revoked, true);
    tm.dispose();
    clearSettings();
});

test('config: the circuit endpoints use the timeouts setting and name the configured URL when it is unreachable', async () => {
    clearSettings();
    settings.backendUrl = 'http://127.0.0.1:9';   // discard port: nothing listens
    const auth = AuthService.getInstance();
    const original = auth.authFetch;
    let seenSignal;
    auth.authFetch = async (p, init) => { seenSignal = init.signal; throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); };
    try {
        const res = await new CircuitExtractorService().extractCircuits('x = 1');
        assert.strictEqual(res.success, false);
        assert.strictEqual(res.code, 'BACKEND_UNAVAILABLE');
        assert.strictEqual(res.error, 'Cannot reach the Quantum Studio backend at http://127.0.0.1:9 (ECONNREFUSED).');
        assert.ok(seenSignal, 'a timeout signal is passed');
        settings['timeouts.extractMs'] = 1_000;
        auth.authFetch = (p, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
        const t0 = Date.now();
        const slow = await new CircuitExtractorService().extractCircuits('x = 1');
        const took = Date.now() - t0;
        assert.strictEqual(slow.code, 'CLIENT_TIMEOUT');
        assert.match(slow.error, /did not respond within 1s/);
        assert.ok(took >= 900 && took < 5_000, `the 1 s setting applied without a reload (${took} ms)`);
    } finally {
        auth.authFetch = original;
        clearSettings();
    }
});

// ── Layering: extension timeout > backend timeout ──────────────────────────

test('layering: no warning with the defaults (10 s / 30 s vs the backend 8 s / 25 s)', () => {
    assert.strictEqual(C.layeringWarning({ extractMs: 10_000, analyzeMs: 30_000 }, { extractMs: 8_000, analyzeMs: 25_000 }), null);
    assert.strictEqual(C.layeringWarning({ extractMs: 10_000, analyzeMs: 30_000 }, null), null, 'an older backend: nothing to compare');
});

test('layering: a timeout not longer than the backend one warns, naming both values', () => {
    const w = C.layeringWarning({ extractMs: 8_000, analyzeMs: 20_000 }, { extractMs: 8_000, analyzeMs: 25_000 });
    assert.match(w, /timeouts\.extractMs \(8000 ms\) is not longer than the backend's EXTRACT_TIMEOUT_MS \(8000 ms\)/);
    assert.match(w, /timeouts\.analyzeMs \(20000 ms\) is not longer than the backend's ANALYZE_TIMEOUT_MS \(25000 ms\)/);
});

test('layering: checkLayering reads <backendUrl>/health and warns once per combination; silent when the backend is down', async () => {
    clearSettings();
    vscode.window.messages.length = 0;
    const calls = [];
    const health = (t) => async (url) => { calls.push(url); return json(200, { status: 'ok', timeouts: t }); };
    assert.strictEqual(await C.checkLayering(health({ extractMs: 8_000, analyzeMs: 25_000 })), null);
    assert.deepStrictEqual(calls, ['http://localhost:3000/health']);
    settings['timeouts.analyzeMs'] = 20_000;
    const w = await C.checkLayering(health({ extractMs: 8_000, analyzeMs: 25_000 }));
    assert.match(w, /timeouts\.analyzeMs \(20000 ms\)/);
    await C.checkLayering(health({ extractMs: 8_000, analyzeMs: 25_000 }));
    assert.strictEqual(warnings().length, 1, 'one-time warning');
    assert.strictEqual(await C.checkLayering(async () => { throw new TypeError('fetch failed'); }), null);
    assert.strictEqual(await C.checkLayering(health(undefined)), null, 'no timeouts in /health: silent');
    assert.strictEqual(warnings().length, 1);
    clearSettings();
});

// ── What the user is told ──────────────────────────────────────────────────

test('errors: HttpStatusError takes the backend envelope\'s error and code; plain bodies keep the HTTP shape', () => {
    const e = new HttpStatusError(400, JSON.stringify({ success: false, error: 'Label is too long.', code: 'VALIDATION_ERROR' }));
    assert.strictEqual(e.message, 'Label is too long.');
    assert.strictEqual(e.code, 'VALIDATION_ERROR');
    assert.strictEqual(e.status, 400);
    assert.deepStrictEqual(describeError(e), { message: 'Label is too long.', code: 'VALIDATION_ERROR' });
    assert.strictEqual(errorText(e), 'Label is too long. (VALIDATION_ERROR)');
    const plain = new HttpStatusError(502, 'Bad Gateway');
    assert.strictEqual(plain.message, 'HTTP 502: Bad Gateway');
    assert.strictEqual(describeError(plain).code, 'HTTP_ERROR');
    assert.strictEqual(describeError(new HttpStatusError(403, 'Access denied')).code, 'NOT_AUTHENTICATED');
});

test('errors: signed out, unreachable (with the configured URL), timeout and anything else', () => {
    clearSettings();
    assert.strictEqual(describeError(new NotAuthenticatedError()).code, 'NOT_AUTHENTICATED');
    assert.strictEqual(describeError(new BackendUnavailableError()).code, 'BACKEND_UNAVAILABLE');
    settings.backendUrl = 'http://qs.local:3001';
    const net = describeError(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }));
    assert.deepStrictEqual(net, { message: 'Cannot reach the Quantum Studio backend at http://qs.local:3001 (ENOTFOUND).', code: 'BACKEND_UNAVAILABLE' });
    assert.strictEqual(describeError(Object.assign(new Error('x'), { name: 'TimeoutError' })).code, 'CLIENT_TIMEOUT');
    assert.deepStrictEqual(describeError(new Error('boom')), { message: 'boom', code: 'CLIENT_ERROR' });
    assert.strictEqual(errorText(new Error('boom')), 'boom');
    clearSettings();
});

test('errors: sign-out tells the user when the backend could not end the server-side session', async () => {
    clearSettings();
    const exp = Date.now() + 3_600_000;
    const tokens = JSON.stringify({ accessToken: 'h.' + Buffer.from(JSON.stringify({ exp: Math.floor(exp / 1000) })).toString('base64url') + '.s', refreshToken: 'R1', accessExpiresAt: exp });
    const data = new Map([['quantum-studio.tokens', tokens]]);
    const secrets = { data, async get(k) { return data.get(k); }, async store(k, v) { data.set(k, v); }, async delete(k) { data.delete(k); }, onDidChange: () => ({ dispose() { } }) };
    const original = global.fetch;
    global.fetch = async (url) => {
        const p = new URL(url).pathname;
        if (p === '/api/auth/me') return json(200, { sub: 'u', email: 'a@b.c', name: 'Ada', preferredUsername: 'ada', roles: [] });
        throw new TypeError('fetch failed');   // /api/auth/logout: backend gone
    };
    const context = { secrets, subscriptions: [] };
    try {
        const auth = AuthService.getInstance();
        await auth.initialize(context);
        vscode.window.messages.length = 0;
        await auth.logout();
        assert.ok(!data.has('quantum-studio.tokens'), 'signed out locally anyway');
        assert.strictEqual(warnings().length, 1);
        assert.match(warnings()[0], /could not be reached to end the session on the server/);
    } finally {
        global.fetch = original;
        context.subscriptions.forEach(d => d.dispose());
    }
});

test('config: a new backend URL keeps the tokens and checks the sign-in again (unreachable → "backend unavailable")', async () => {
    clearSettings();
    const exp = Date.now() + 3_600_000;
    const tokens = JSON.stringify({ accessToken: 'h.' + Buffer.from(JSON.stringify({ exp: Math.floor(exp / 1000) })).toString('base64url') + '.s', refreshToken: 'R1', accessExpiresAt: exp });
    const data = new Map([['quantum-studio.tokens', tokens]]);
    const secrets = { data, async get(k) { return data.get(k); }, async store(k, v) { data.set(k, v); }, async delete(k) { data.delete(k); }, onDidChange: () => ({ dispose() { } }) };
    const original = global.fetch;
    const hosts = [];
    global.fetch = async (url) => {
        const u = new URL(url);
        hosts.push(u.host);
        if (u.host === 'localhost:3000' && u.pathname === '/api/auth/me') return json(200, { sub: 'u', email: 'a@b.c', name: 'Ada', preferredUsername: 'ada', roles: [] });
        throw new TypeError('fetch failed');
    };
    const context = { secrets, subscriptions: [] };
    const auth = AuthService.getInstance();
    auth.recheckIntervalMs = 1_000_000;
    try {
        const user = await auth.initialize(context);
        assert.strictEqual(user && user.name, 'Ada');
        const events = [];
        const sub = auth.onAuthChanged(u => events.push(u));
        settings.backendUrl = 'http://new-host:3000';
        const after = await auth.recheckAfterBackendChange();
        assert.strictEqual(after, null);
        assert.strictEqual(auth.backendUnavailable, true, 'unreachable new backend: "backend unavailable", not signed out');
        assert.ok(data.has('quantum-studio.tokens'), 'tokens kept');
        assert.deepStrictEqual(events, [null]);
        assert.strictEqual(hosts[hosts.length - 1], 'new-host:3000');
        settings.backendUrl = 'http://localhost:3000';
        const back = await auth.recheckAfterBackendChange();
        assert.strictEqual(back && back.name, 'Ada', 'back to the old backend: signed in again');
        sub.dispose && sub.dispose();
    } finally {
        global.fetch = original;
        context.subscriptions.forEach(d => d.dispose());
        clearSettings();
    }
});

module.exports = tests;
