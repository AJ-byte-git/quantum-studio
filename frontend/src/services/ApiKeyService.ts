import * as vscode from 'vscode';
import { AuthService } from './AuthService';

const BACKEND_URL = 'http://localhost:3000';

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
        const auth = AuthService.getInstance();
        const token = (auth as any)._token as string | null;
        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
        };
        if (token) headers['Authorization'] = `Bearer ${token}`;

        return new Promise((resolve, reject) => {
            const http = require('http');
            const body = JSON.stringify({ provider, secret_key: secretKey, label, model });
            const req = http.request(
                {
                    hostname: 'localhost', port: 3000,
                    path: '/api/api-keys', method: 'POST', headers: { ...headers, 'Content-Length': Buffer.byteLength(body) }
                },
                (res: any) => {
                    let data = '';
                    res.on('data', (c: any) => data += c);
                    res.on('end', () => {
                        if (res.statusCode >= 200 && res.statusCode < 300) {
                            try { resolve(JSON.parse(data)); } catch { reject(new Error('Invalid JSON')); }
                        } else { reject(new Error(`HTTP ${res.statusCode}: ${data}`)); }
                    });
                }
            );
            req.on('error', reject);
            req.write(body);
            req.end();
        });
    }

    /** Remove an API key by ID. */
    public async deleteKey(id: string): Promise<void> {
        const auth = AuthService.getInstance();
        const token = (auth as any)._token as string | null;
        const headers: Record<string, string> = { 'Accept': 'application/json' };
        if (token) headers['Authorization'] = `Bearer ${token}`;

        return new Promise((resolve, reject) => {
            const http = require('http');
            const req = http.request(
                { hostname: 'localhost', port: 3000, path: `/api/api-keys/${id}`, method: 'DELETE', headers },
                (res: any) => {
                    let data = '';
                    res.on('data', (c: any) => data += c);
                    res.on('end', () => {
                        if (res.statusCode >= 200 && res.statusCode < 300) { resolve(); }
                        else { reject(new Error(`HTTP ${res.statusCode}: ${data}`)); }
                    });
                }
            );
            req.on('error', reject);
            req.end();
        });
    }
}
