'use strict';
/** AuthService: tokens kept + backend down at start-up is "backend unavailable", not signed out (V2-AUTH). */
const assert = require('assert');
const path = require('path');
const { install } = require('./vscode-stub');

const vscode = install();
const OUT = path.join(__dirname, '..', '..', 'out', 'services');
const { AuthService } = require(path.join(OUT, 'AuthService.js'));

const NEW_KEY = 'quantum-studio.tokens';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const jwt = expMs => `h.${Buffer.from(JSON.stringify({ exp: Math.floor(expMs / 1000) })).toString('base64url')}.s`;
const USER = { sub: 'u1', email: 'a@b.c', name: 'Ada', preferredUsername: 'ada', roles: [] };

function makeSecrets(initial = {}) {
    const data = new Map(Object.entries(initial));
    const listeners = new Set();
    const notify = key => setImmediate(() => listeners.forEach(l => l({ key })));
    return {
        data,
        async get(k) { return data.get(k); },
        async store(k, v) { data.set(k, v); notify(k); },
        async delete(k) { if (data.delete(k)) notify(k); },
        onDidChange(l) { listeners.add(l); return { dispose() { listeners.delete(l); } }; },
    };
}

const signedInSecrets = () => makeSecrets({
    [NEW_KEY]: JSON.stringify({ accessToken: jwt(Date.now() + 3_600_000), refreshToken: 'R1', accessExpiresAt: Date.now() + 3_600_000 }),
});

/** Replaces global fetch with `handler(pathname) -> Response | 'down'`; returns a restore fn and the call log. */
function mockBackend(handler) {
    const original = global.fetch;
    const calls = [];
    global.fetch = async (url) => {
        const p = new URL(url).pathname;
        calls.push(p);
        const out = handler(p);
        if (out === 'down') throw new TypeError('fetch failed');
        return out;
    };
    return { calls, restore: () => { global.fetch = original; } };
}
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** A fresh AuthService state over `secrets`; fast re-check interval. */
async function start(secrets, intervalMs = 20) {
    const auth = AuthService.getInstance();
    auth.recheckIntervalMs = intervalMs;
    vscode.window.messages.length = 0;
    const events = { auth: [], availability: [] };
    const subs = [auth.onAuthChanged(u => events.auth.push(u)), auth.onAvailabilityChanged(v => events.availability.push(v))];
    const context = { secrets, subscriptions: [] };
    const user = await auth.initialize(context);
    return { auth, user, events, stop() { context.subscriptions.forEach(d => d.dispose()); subs.forEach(s => s.dispose && s.dispose()); } };
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('auth-service: backend down at start-up keeps the tokens and is not "signed out"', async () => {
    const secrets = signedInSecrets();
    const backend = mockBackend(() => 'down');
    const s = await start(secrets, 1_000_000);
    try {
        assert.strictEqual(s.user, null);
        assert.strictEqual(s.auth.currentUser, null);
        assert.strictEqual(s.auth.backendUnavailable, true, 'flagged unavailable');
        assert.ok(secrets.data.has(NEW_KEY), 'tokens kept');
        assert.deepStrictEqual(s.events.availability, [true]);
        assert.deepStrictEqual(s.events.auth, [], 'no sign-out event');
        assert.strictEqual(vscode.window.messages.filter(m => m.level === 'warning').length, 0, 'no "sign-in expired" notification');
    } finally { s.stop(); backend.restore(); }
});

test('auth-service: it re-checks by itself and signs the user in when the backend is back', async () => {
    const secrets = signedInSecrets();
    let up = false;
    const backend = mockBackend(_p => (up ? json(200, USER) : 'down'));
    const s = await start(secrets, 20);
    try {
        assert.strictEqual(s.auth.backendUnavailable, true);
        await sleep(70);                                       // several failed re-checks: still unavailable, nothing fired
        assert.strictEqual(s.auth.backendUnavailable, true);
        assert.deepStrictEqual(s.events.auth, []);
        assert.ok(backend.calls.length >= 2, 'it keeps looking');

        up = true;
        await sleep(80);
        assert.strictEqual(s.auth.backendUnavailable, false);
        assert.deepStrictEqual(s.auth.currentUser, USER);
        assert.deepStrictEqual(s.events.auth, [USER], 'signed in, announced once');
        assert.deepStrictEqual(s.events.availability, [true, false]);

        const settled = backend.calls.length;
        await sleep(80);
        assert.strictEqual(backend.calls.length, settled, 'polling stops once the backend answers');
    } finally { s.stop(); backend.restore(); }
});

test('auth-service: a window focus re-checks immediately', async () => {
    const secrets = signedInSecrets();
    let up = false;
    const backend = mockBackend(() => (up ? json(200, USER) : 'down'));
    const s = await start(secrets, 1_000_000);                  // timer effectively off
    try {
        assert.strictEqual(s.auth.backendUnavailable, true);
        up = true;
        vscode.window.onDidChangeWindowState.fire({ focused: false });
        await sleep(30);
        assert.strictEqual(s.auth.backendUnavailable, true, 'losing focus does nothing');
        vscode.window.onDidChangeWindowState.fire({ focused: true });
        await sleep(30);
        assert.strictEqual(s.auth.backendUnavailable, false);
        assert.deepStrictEqual(s.auth.currentUser, USER);
    } finally { s.stop(); backend.restore(); }
});

test('auth-service: a 5xx from the backend is also "unavailable", not signed out', async () => {
    const secrets = signedInSecrets();
    const backend = mockBackend(() => json(500, { status: 'error' }));
    const s = await start(secrets, 1_000_000);
    try {
        assert.strictEqual(s.auth.backendUnavailable, true);
        assert.ok(secrets.data.has(NEW_KEY));
    } finally { s.stop(); backend.restore(); }
});

test('auth-service: nobody signed in is not "unavailable", even with the backend down', async () => {
    const backend = mockBackend(() => 'down');
    const s = await start(makeSecrets(), 20);
    try {
        assert.strictEqual(s.user, null);
        assert.strictEqual(s.auth.backendUnavailable, false);
        assert.deepStrictEqual(s.events.availability, []);
        assert.strictEqual(backend.calls.length, 0);
    } finally { s.stop(); backend.restore(); }
});

test('auth-service: a really expired session at start-up is signed out (not unavailable), with one notification', async () => {
    const secrets = makeSecrets({
        [NEW_KEY]: JSON.stringify({ accessToken: jwt(Date.now() - 1000), refreshToken: 'R1', accessExpiresAt: Date.now() - 1000 }),
    });
    const backend = mockBackend(p => (p === '/api/auth/refresh' ? json(401, { status: 'fail', code: 'REFRESH_EXPIRED' }) : json(403, {})));
    const s = await start(secrets, 1_000_000);
    try {
        assert.strictEqual(s.user, null);
        assert.strictEqual(s.auth.backendUnavailable, false);
        assert.strictEqual(secrets.data.has(NEW_KEY), false, 'tokens cleared');
        assert.strictEqual(vscode.window.messages.filter(m => m.level === 'warning').length, 1);
    } finally { s.stop(); backend.restore(); }
});

test('auth-service: signing out while unavailable stops the polling', async () => {
    const secrets = signedInSecrets();
    const backend = mockBackend(() => 'down');
    const s = await start(secrets, 20);
    try {
        assert.strictEqual(s.auth.backendUnavailable, true);
        await s.auth.logout();                                  // backend down: best effort, then cleared locally
        assert.strictEqual(secrets.data.has(NEW_KEY), false);
        await sleep(30);
        const after = backend.calls.length;
        await sleep(80);
        assert.strictEqual(backend.calls.length, after, 'no more re-checks');
        assert.strictEqual(s.auth.backendUnavailable, false);
    } finally { s.stop(); backend.restore(); }
});

module.exports = tests;
