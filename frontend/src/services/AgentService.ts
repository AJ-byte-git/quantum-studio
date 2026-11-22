import { backendJson, PostOutcome } from './CircuitExtractorService';

/**
 * Client for Agent mode (`/api/ai/agent`, V2 spec §10) and the Gemini model list (`/api/ai/models`, V2-F7).
 * Every call goes through `backendJson` (auth refresh, timeouts, error envelopes); none of them throws.
 */

export type AgentStatus = 'queued' | 'running' | 'succeeded' | 'unverified' | 'failed' | 'cancelled';
export const AGENT_TERMINAL: readonly AgentStatus[] = ['succeeded', 'unverified', 'failed', 'cancelled'];

export interface AgentStep { kind: string; ok: boolean | null; text: string; at?: number }

export interface AgentUsage {
    model: string | null;
    keyLabel?: string | null;
    modelCalls: number;
    promptTokens: number;
    outputTokens: number;
    totalTokens: number;
    runnerCalls: number;
    editAttempts: number;
    elapsedMs: number;
}

export interface AgentProposal {
    text: string;
    fileName: string;
    baseVersion: number;
    baseHash: string;
    attempt: number;
    /** 'verified' (status succeeded) or 'best' (the best attempt of an unverified run, U3). */
    label: 'verified' | 'best';
    editedLines: string | null;
}

export interface AgentRunView {
    runId: string;
    status: AgentStatus;
    fileName: string;
    documentVersion: number;
    baseHash: string;
    steps: AgentStep[];
    usage: AgentUsage;
    caps?: { editAttempts: number; runnerCalls: number; modelCalls: number; wallClockMs: number };
    proposal?: AgentProposal;
    verification?: { verified: boolean; extracted: boolean; checks: { check: string; passed: boolean }[]; attempt: number };
    explanation?: string;
    reason?: string;
    errorCode?: string;
}

export interface AgentStartInput {
    goal: string;
    fileText: string;
    fileName: string;
    documentVersion: number;
    apiKeyId?: string;
    selectedCircuit?: string;
}

export interface GeminiModelOption { id: string; displayName: string; tier: 'free-likely' | 'paid'; recommended: boolean }
export interface ModelList { source: 'live' | 'fallback'; models: GeminiModelOption[]; reason?: string; storedModel?: string | null; storedModelAvailable?: boolean }

export type ApiOutcome<T> = { ok: true; data: T } | { ok: false; error: string; code: string; status?: number; cancelled?: boolean };

const AGENT_TIMEOUT_MS = 15_000;
const MODELS_TIMEOUT_MS = 20_000;

function outcome<T>(out: PostOutcome<T>, check: (d: any) => boolean, what: string): ApiOutcome<T> {
    if (out.kind === 'cancelled') return { ok: false, error: 'Cancelled.', code: 'CANCELLED', cancelled: true };
    if (out.kind === 'error') return { ok: false, error: out.error, code: out.code, status: out.status };
    if (!check(out.data)) return { ok: false, error: `Unexpected response from ${what}.`, code: 'INVALID_RESPONSE' };
    return { ok: true, data: out.data };
}

const isRun = (d: any) => !!d && typeof d.runId === 'string' && typeof d.status === 'string' && Array.isArray(d.steps);
const isModelList = (d: any) => !!d && Array.isArray(d.models);

/** The transport, swappable in tests. */
export type BackendJson = typeof backendJson;

export class AgentService {
    constructor(private readonly send: BackendJson = backendJson) { }

    async start(input: AgentStartInput): Promise<ApiOutcome<AgentRunView>> {
        return outcome(await this.send<AgentRunView>('/api/ai/agent', input, { timeoutMs: AGENT_TIMEOUT_MS }), isRun, 'the agent');
    }

    async get(runId: string, signal?: AbortSignal): Promise<ApiOutcome<AgentRunView>> {
        const out = await this.send<AgentRunView>(`/api/ai/agent/${encodeURIComponent(runId)}`, undefined, { timeoutMs: AGENT_TIMEOUT_MS, method: 'GET', signal });
        return outcome(out, isRun, 'the agent');
    }

    async cancel(runId: string): Promise<ApiOutcome<AgentRunView>> {
        const out = await this.send<AgentRunView>(`/api/ai/agent/${encodeURIComponent(runId)}`, undefined, { timeoutMs: AGENT_TIMEOUT_MS, method: 'DELETE' });
        return outcome(out, isRun, 'the agent');
    }

    /** The models a key that is being added offers (the key is validated by Google, never stored). */
    async modelsForNewKey(key: string): Promise<ApiOutcome<ModelList>> {
        return outcome(await this.send<ModelList>('/api/ai/models', { key }, { timeoutMs: MODELS_TIMEOUT_MS }), isModelList, 'the model list');
    }

    /** The models a saved key offers, and whether its stored model is still one of them. */
    async modelsForSavedKey(apiKeyId: string): Promise<ApiOutcome<ModelList>> {
        const out = await this.send<ModelList>(`/api/ai/models?apiKeyId=${encodeURIComponent(apiKeyId)}`, undefined, { timeoutMs: MODELS_TIMEOUT_MS, method: 'GET' });
        return outcome(out, isModelList, 'the model list');
    }

    /** PATCH /api/api-keys/:id { model }: pick a replacement for a retired model. */
    async updateKeyModel(apiKeyId: string, model: string): Promise<ApiOutcome<{ id: unknown; model: string }>> {
        const out = await this.send<{ id: unknown; model: string }>(`/api/api-keys/${encodeURIComponent(apiKeyId)}`, { model }, { timeoutMs: MODELS_TIMEOUT_MS, method: 'PATCH' });
        return outcome(out, d => !!d && typeof d.model === 'string', 'the key update');
    }
}
