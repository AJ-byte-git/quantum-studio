"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ProgressService = void 0;
const AuthService_1 = require("./AuthService");
/**
 * ProgressService — handles adaptive learning path, struggle metrics,
 * and per-user lesson completion progress synced to the backend.
 */
class ProgressService {
    static _instance;
    static getInstance() {
        if (!ProgressService._instance) {
            ProgressService._instance = new ProgressService();
        }
        return ProgressService._instance;
    }
    constructor() { }
    /** Fetch struggle metrics for the current user. */
    async getStruggleMetrics() {
        const auth = AuthService_1.AuthService.getInstance();
        if (!auth.currentUser)
            return [];
        const res = await auth.authenticatedGet('/api/progress/struggle');
        return res || [];
    }
    /**
     * Fetch the list of completed lesson IDs for the current user in a given domain.
     * Returns an empty array if not logged in or on network error.
     */
    async getLessonProgress(domainId) {
        const auth = AuthService_1.AuthService.getInstance();
        if (!auth.currentUser)
            return [];
        try {
            const res = await auth.authenticatedGet(`/api/progress/learn?domain_id=${encodeURIComponent(domainId)}`);
            return Array.isArray(res) ? res : [];
        }
        catch {
            return [];
        }
    }
    /**
     * Record a lesson as completed on the backend (fire-and-forget friendly).
     * Silently ignores network errors so local state is always the source of truth offline.
     */
    async recordLessonComplete(domainId, lessonId) {
        const auth = AuthService_1.AuthService.getInstance();
        if (!auth.currentUser)
            return;
        const token = auth._token;
        const headers = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
        };
        if (token)
            headers['Authorization'] = `Bearer ${token}`;
        return new Promise((resolve) => {
            const http = require('http');
            const body = JSON.stringify({ lesson_id: lessonId, domain_id: domainId });
            const req = http.request({
                hostname: 'localhost', port: 3000,
                path: '/api/progress/learn', method: 'POST',
                headers: { ...headers, 'Content-Length': Buffer.byteLength(body) }
            }, (res) => {
                res.on('data', () => { }); // drain
                res.on('end', () => resolve());
            });
            req.on('error', () => resolve()); // never reject — local state is fallback
            req.write(body);
            req.end();
        });
    }
    /** Reorder a list of concept IDs based on the user's adaptive path (weak areas first). */
    async getAdaptivePath(conceptIds) {
        const auth = AuthService_1.AuthService.getInstance();
        if (!auth.currentUser)
            return conceptIds;
        const token = auth._token;
        const headers = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
        };
        if (token)
            headers['Authorization'] = `Bearer ${token}`;
        return new Promise((resolve) => {
            const http = require('http');
            const body = JSON.stringify({ conceptIds });
            const req = http.request({
                hostname: 'localhost', port: 3000,
                path: '/api/progress/adaptive-path', method: 'POST',
                headers: { ...headers, 'Content-Length': Buffer.byteLength(body) }
            }, (res) => {
                let data = '';
                res.on('data', (c) => data += c);
                res.on('end', () => {
                    try {
                        if (res.statusCode >= 200 && res.statusCode < 300) {
                            resolve(JSON.parse(data));
                        }
                        else {
                            resolve(conceptIds);
                        }
                    }
                    catch {
                        resolve(conceptIds);
                    }
                });
            });
            req.on('error', () => resolve(conceptIds));
            req.write(body);
            req.end();
        });
    }
}
exports.ProgressService = ProgressService;
//# sourceMappingURL=ProgressService.js.map