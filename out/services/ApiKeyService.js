"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ApiKeyService = void 0;
const AuthService_1 = require("./AuthService");
const BACKEND_URL = 'http://localhost:3000';
/**
 * ApiKeyService — manages AI model API keys via the backend.
 * Keys are hashed server-side; only label + provider are returned.
 */
class ApiKeyService {
    static _instance;
    static getInstance() {
        if (!ApiKeyService._instance) {
            ApiKeyService._instance = new ApiKeyService();
        }
        return ApiKeyService._instance;
    }
    constructor() { }
    /** Fetch all active API keys for the current user. */
    async getKeys() {
        const auth = AuthService_1.AuthService.getInstance();
        const res = await auth.authenticatedGet('/api/api-keys');
        return res || [];
    }
    /**
     * Add a new AI model API key.
     * @param provider - AI model name e.g. "Google Gemini"
     * @param secretKey - Raw API key (sent to backend, encrypted at rest)
     * @param label - Optional display label
     * @param model - Optional model name e.g. "gemini-2.0-flash"
     */
    async addKey(provider, secretKey, label, model) {
        const auth = AuthService_1.AuthService.getInstance();
        const token = auth._token;
        const headers = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
        };
        if (token)
            headers['Authorization'] = `Bearer ${token}`;
        return new Promise((resolve, reject) => {
            const http = require('http');
            const body = JSON.stringify({ provider, secret_key: secretKey, label, model });
            const req = http.request({
                hostname: 'localhost', port: 3000,
                path: '/api/api-keys', method: 'POST', headers: { ...headers, 'Content-Length': Buffer.byteLength(body) }
            }, (res) => {
                let data = '';
                res.on('data', (c) => data += c);
                res.on('end', () => {
                    if (res.statusCode >= 200 && res.statusCode < 300) {
                        try {
                            resolve(JSON.parse(data));
                        }
                        catch {
                            reject(new Error('Invalid JSON'));
                        }
                    }
                    else {
                        reject(new Error(`HTTP ${res.statusCode}: ${data}`));
                    }
                });
            });
            req.on('error', reject);
            req.write(body);
            req.end();
        });
    }
    /** Remove an API key by ID. */
    async deleteKey(id) {
        const auth = AuthService_1.AuthService.getInstance();
        const token = auth._token;
        const headers = { 'Accept': 'application/json' };
        if (token)
            headers['Authorization'] = `Bearer ${token}`;
        return new Promise((resolve, reject) => {
            const http = require('http');
            const req = http.request({ hostname: 'localhost', port: 3000, path: `/api/api-keys/${id}`, method: 'DELETE', headers }, (res) => {
                let data = '';
                res.on('data', (c) => data += c);
                res.on('end', () => {
                    if (res.statusCode >= 200 && res.statusCode < 300) {
                        resolve();
                    }
                    else {
                        reject(new Error(`HTTP ${res.statusCode}: ${data}`));
                    }
                });
            });
            req.on('error', reject);
            req.end();
        });
    }
}
exports.ApiKeyService = ApiKeyService;
//# sourceMappingURL=ApiKeyService.js.map