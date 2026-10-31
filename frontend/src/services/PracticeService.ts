import { AuthService } from './AuthService';

export interface PracticeAttempt {
    exercise_id: string;
    domain_id: string;
    total_attempts: number;
    pass_count: number;
    last_attempted_at: string;
}

/**
 * PracticeService — records and retrieves exercise attempt history per user.
 */
export class PracticeService {
    private static _instance: PracticeService;

    public static getInstance(): PracticeService {
        if (!PracticeService._instance) {
            PracticeService._instance = new PracticeService();
        }
        return PracticeService._instance;
    }

    private constructor() { }

    /**
     * Fetch aggregated attempt summary per exercise for the current user.
     * Returns total_attempts and pass_count per exercise (used by the sidebar).
     */
    public async getAttempts(): Promise<PracticeAttempt[]> {
        const auth = AuthService.getInstance();
        if (!auth.currentUser) return [];
        const res = await auth.authenticatedGet('/api/practice/summary');
        return (res as PracticeAttempt[]) || [];
    }

    /**
     * Record an exercise attempt (pass or fail).
     * @param contextSnapshot - The current editor text at the time of attempt.
     */
    public async recordAttempt(exerciseId: string, domainId: string, passed: boolean, contextSnapshot?: string): Promise<void> {
        const auth = AuthService.getInstance();
        if (!auth.currentUser) return;

        const token = (auth as any)._token as string | null;
        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
        };
        if (token) headers['Authorization'] = `Bearer ${token}`;

        return new Promise((resolve, reject) => {
            const http = require('http');
            const body = JSON.stringify({
                exercise_id: exerciseId,
                domain_id: domainId,
                passed,
                // Only include context_snapshot if provided — avoids sending empty strings
                ...(contextSnapshot ? { context_snapshot: contextSnapshot } : {}),
            });
            const req = http.request(
                {
                    hostname: 'localhost', port: 3000,
                    path: '/api/practice', method: 'POST',
                    headers: { ...headers, 'Content-Length': Buffer.byteLength(body) }
                },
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
            req.write(body);
            req.end();
        });
    }
}
