import * as vscode from 'vscode';
import { AuthService, authFetch, HttpStatusError } from './AuthService';

export interface ApiKey {
    id: string;
    label: string;
    provider: string;
    model: string | null;
    created_at: string;
    usage_count: number;
}

/**
 * ApiKeyService — manages AI model API keys via the backend.
 * Keys are hashed server-side; only label + provider are returned.
 */
export class ApiKeyService {
    private static _instance: ApiKeyService;

    public static getInstance(): ApiKeyService {
        if (!ApiKeyService._instance) {
            ApiKeyService._instance = new ApiKeyService();
        }
        return ApiKeyService._instance;
    }

    private constructor() { }

    /** Fetch all active API keys for the current user. */
    public async getKeys(): Promise<ApiKey[]> {
        const auth = AuthService.getInstance();
        const res = await auth.authenticatedGet('/api/api-keys');
        return (res as ApiKey[]) || [];
    }

    /**
     * Add a new AI model API key.
     * @param provider - AI model name e.g. "Google Gemini"
     * @param secretKey - Raw API key (sent to backend, encrypted at rest)
     * @param label - Optional display label
     * @param model - Optional model name e.g. "gemini-2.0-flash"
     */
    public async addKey(provider: string, secretKey: string, label?: string, model?: string): Promise<ApiKey> {
        const res = await authFetch('/api/api-keys', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify({ provider, secret_key: secretKey, label, model }),
        });
        const data = await res.text();
        if (res.status >= 200 && res.status < 300) {
            try { return JSON.parse(data); } catch { throw new Error('Invalid JSON'); }
        }
        throw new HttpStatusError(res.status, data);   // the backend's error text and code (V2-T)
    }

    /** Remove an API key by ID. */
    public async deleteKey(id: string): Promise<void> {
        const res = await authFetch(`/api/api-keys/${encodeURIComponent(id)}`, {
            method: 'DELETE',
            headers: { 'Accept': 'application/json' },
        });
        if (res.status >= 200 && res.status < 300) return;
        throw new HttpStatusError(res.status, await res.text());
    }
}
