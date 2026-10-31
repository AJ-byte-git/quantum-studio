"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PracticeService = void 0;
const AuthService_1 = require("./AuthService");
/**
 * PracticeService — records and retrieves exercise attempt history per user.
 */
class PracticeService {
    static _instance;
    static getInstance() {
        if (!PracticeService._instance) {
            PracticeService._instance = new PracticeService();
        }
        return PracticeService._instance;
    }
    constructor() { }
    /**
     * Fetch aggregated attempt summary per exercise for the current user.
     * Returns total_attempts and pass_count per exercise (used by the sidebar).
     */
    async getAttempts() {
        const auth = AuthService_1.AuthService.getInstance();
        if (!auth.currentUser)
            return [];
        const res = await auth.authenticatedGet('/api/practice/summary');
        return res || [];
    }
    /**
     * Record an exercise attempt (pass or fail).
     * @param contextSnapshot - The current editor text at the time of attempt.
     */
    async recordAttempt(exerciseId, domainId, passed, contextSnapshot) {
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
        return new Promise((resolve, reject) => {
            const http = require('http');
            const body = JSON.stringify({
                exercise_id: exerciseId,
                domain_id: domainId,
                passed,
                // Only include context_snapshot if provided — avoids sending empty strings
                ...(contextSnapshot ? { context_snapshot: contextSnapshot } : {}),
            });
            const req = http.request({
                hostname: 'localhost', port: 3000,
                path: '/api/practice', method: 'POST',
                headers: { ...headers, 'Content-Length': Buffer.byteLength(body) }
            }, (res) => {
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
            req.write(body);
            req.end();
        });
    }
}
exports.PracticeService = PracticeService;
//# sourceMappingURL=PracticeService.js.map