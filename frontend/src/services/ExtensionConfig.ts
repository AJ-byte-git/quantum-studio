import * as vscode from 'vscode';

/**
 * The extension's own settings (V2-T, spec T1): where the backend is and how long to wait for it.
 *
 * - `quantumStudio.backendUrl` (default `http://localhost:3000`): `http(s)://host[:port]` only (no path, query,
 *   fragment or credentials); a trailing slash is trimmed. An invalid value falls back to the default, and the
 *   user is told once per value.
 * - `quantumStudio.timeouts.extractMs` (default 10000) / `quantumStudio.timeouts.analyzeMs` (default 30000).
 *
 * Every read goes to VS Code's configuration (cheap and cached by VS Code), so a change applies to the next
 * request without a reload. `onDidChange` lets the owners of longer-lived state react (AuthService re-checks the
 * sign-in against the new URL, keeping the stored tokens).
 *
 * Layering rule (V2 spec §11): runner timeout < API timeout < extension timeout. `checkLayering()` reads the
 * API's effective timeouts from its unauthenticated `GET /health` and warns once when ours are not longer.
 */

export const DEFAULT_BACKEND_URL = 'http://localhost:3000';
export const DEFAULT_EXTRACT_TIMEOUT_MS = 10_000;
export const DEFAULT_ANALYZE_TIMEOUT_MS = 30_000;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_EXTRACT_TIMEOUT_MS = 180_000;
export const MAX_ANALYZE_TIMEOUT_MS = 900_000;

const SECTION = 'quantumStudio';
const KEY_URL = 'backendUrl';
const KEY_EXTRACT = 'timeouts.extractMs';
const KEY_ANALYZE = 'timeouts.analyzeMs';

export type UrlCheck = { ok: true; url: string } | { ok: false; error: string };

/** `http(s)://host[:port]` with the trailing slash trimmed, or why the value is not one. */
export function normalizeBackendUrl(raw: unknown): UrlCheck {
    if (typeof raw !== 'string' || !raw.trim()) return { ok: false, error: 'it is empty' };
    const text = raw.trim().replace(/\/+$/, '');
    let u: URL;
    try {
        u = new URL(text);
    } catch {
        return { ok: false, error: 'it is not a URL' };
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: 'it must start with http:// or https://' };
    if (!u.hostname) return { ok: false, error: 'it has no host' };
    if (u.username || u.password) return { ok: false, error: 'it must not contain a user name or password' };
    if (u.pathname !== '/' && u.pathname !== '') return { ok: false, error: 'it must not have a path (use only http(s)://host[:port])' };
    if (u.search || text.includes('?')) return { ok: false, error: 'it must not have a query' };
    if (u.hash || text.includes('#')) return { ok: false, error: 'it must not have a fragment' };
    return { ok: true, url: `${u.protocol}//${u.host}` };
}

/** A whole number of milliseconds in [MIN_TIMEOUT_MS, max], else `fallback`. */
export function sanitizeTimeout(raw: unknown, fallback: number, max: number): number {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\s*\d+\s*$/.test(raw) ? Number(raw) : NaN;
    return Number.isInteger(n) && n >= MIN_TIMEOUT_MS && n <= max ? n : fallback;
}

function settings() {
    return vscode.workspace.getConfiguration(SECTION);
}

const warnedUrls = new Set<string>();

/** The backend URL to use now (the default when the setting is invalid; that is reported once per value). */
export function backendUrl(): string {
    const raw = settings().get<unknown>(KEY_URL, DEFAULT_BACKEND_URL);
    const check = normalizeBackendUrl(raw);
    if (check.ok) return check.url;
    const key = String(raw);
    if (!warnedUrls.has(key)) {
        warnedUrls.add(key);
        void Promise.resolve(vscode.window.showWarningMessage(
            `Quantum Studio: the setting "quantumStudio.backendUrl" (${key.slice(0, 80)}) is not valid: ${check.error}. Using ${DEFAULT_BACKEND_URL}.`,
        )).catch(() => { });
    }
    return DEFAULT_BACKEND_URL;
}

export function extractTimeoutMs(): number {
    return sanitizeTimeout(settings().get<unknown>(KEY_EXTRACT, DEFAULT_EXTRACT_TIMEOUT_MS), DEFAULT_EXTRACT_TIMEOUT_MS, MAX_EXTRACT_TIMEOUT_MS);
}

export function analyzeTimeoutMs(): number {
    return sanitizeTimeout(settings().get<unknown>(KEY_ANALYZE, DEFAULT_ANALYZE_TIMEOUT_MS), DEFAULT_ANALYZE_TIMEOUT_MS, MAX_ANALYZE_TIMEOUT_MS);
}

export interface ConfigChange { backendUrl: boolean; timeouts: boolean }

/** Fires when one of these settings changes. */
export function onDidChange(listener: (change: ConfigChange) => void): vscode.Disposable {
    return vscode.workspace.onDidChangeConfiguration((e: vscode.ConfigurationChangeEvent) => {
        const change = {
            backendUrl: e.affectsConfiguration(`${SECTION}.${KEY_URL}`),
            timeouts: e.affectsConfiguration(`${SECTION}.${KEY_EXTRACT}`) || e.affectsConfiguration(`${SECTION}.${KEY_ANALYZE}`),
        };
        if (change.backendUrl || change.timeouts) listener(change);
    });
}

// ── Layering check (extension timeout > API timeout) ────────────────────────────

export interface ApiTimeouts { extractMs: number; analyzeMs: number }

/** Warning text when our timeouts are not longer than the API's, else null. */
export function layeringWarning(ours: ApiTimeouts, api: ApiTimeouts | null | undefined): string | null {
    if (!api || !Number.isFinite(api.extractMs) || !Number.isFinite(api.analyzeMs)) return null;
    const problems: string[] = [];
    if (ours.extractMs <= api.extractMs) problems.push(`timeouts.extractMs (${ours.extractMs} ms) is not longer than the backend's EXTRACT_TIMEOUT_MS (${api.extractMs} ms)`);
    if (ours.analyzeMs <= api.analyzeMs) problems.push(`timeouts.analyzeMs (${ours.analyzeMs} ms) is not longer than the backend's ANALYZE_TIMEOUT_MS (${api.analyzeMs} ms)`);
    if (!problems.length) return null;
    return `Quantum Studio: ${problems.join('; ')}. Slow requests will end here before the backend can report what happened. Keep runner < backend < extension.`;
}

const warnedLayering = new Set<string>();

/**
 * GET `<backendUrl>/health` (no sign-in needed) and warn once per combination when our timeouts are not longer
 * than the API's. Silent when the backend is down or too old to report its timeouts. Never throws.
 */
export async function checkLayering(fetchImpl: typeof fetch = (...a) => fetch(...a)): Promise<string | null> {
    const base = backendUrl();
    const ours = { extractMs: extractTimeoutMs(), analyzeMs: analyzeTimeoutMs() };
    let api: ApiTimeouts | null = null;
    try {
        const res = await fetchImpl(`${base}/health`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(5_000) });
        if (res.ok) {
            const t = (await res.json() as any)?.timeouts;
            if (t && Number.isFinite(t.extractMs) && Number.isFinite(t.analyzeMs)) api = { extractMs: Number(t.extractMs), analyzeMs: Number(t.analyzeMs) };
        }
    } catch {
        return null;
    }
    const warning = layeringWarning(ours, api);
    if (!warning) return null;
    const key = `${base}|${ours.extractMs}|${ours.analyzeMs}|${api?.extractMs}|${api?.analyzeMs}`;
    if (warnedLayering.has(key)) return warning;
    warnedLayering.add(key);
    void Promise.resolve(vscode.window.showWarningMessage(warning, 'Open Settings'))
        .then((choice) => { if (choice === 'Open Settings') return vscode.commands.executeCommand('workbench.action.openSettings', 'quantumStudio.timeouts'); })
        .catch(() => { });
    return warning;
}
