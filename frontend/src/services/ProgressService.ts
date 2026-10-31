import { AuthService } from './AuthService';

export interface StruggleMetric {
    concept_id: string;
    attempts: number;
    failures: number;
    score: number;
    last_attempted_at: string;
}

/**
 * ProgressService — handles adaptive learning path, struggle metrics,
 * and per-user lesson completion progress synced to the backend.
 */
export class ProgressService {
    private static _instance: ProgressService;

    public static getInstance(): ProgressService {
        if (!ProgressService._instance) {
            ProgressService._instance = new ProgressService();
        }
        return ProgressService._instance;
    }

    private constructor() { }

    /** Fetch struggle metrics for the current user. */
    public async getStruggleMetrics(): Promise<StruggleMetric[]> {
        const auth = AuthService.getInstance();
        if (!auth.currentUser) return [];
        const res = await auth.authenticatedGet('/api/progress/struggle');
        return (res as StruggleMetric[]) || [];
    }

    /**
     * Fetch the list of completed lesson IDs for the current user in a given domain.
     * Returns an empty array if not logged in or on network error.
     */
    public async getLessonProgress(domainId: string): Promise<string[]> {
        const auth = AuthService.getInstance();
        if (!auth.currentUser) return [];
        try {
            const res = await auth.authenticatedGet(`/api/progress/learn?domain_id=${encodeURIComponent(domainId)}`);
            return Array.isArray(res) ? (res as string[]) : [];
        } catch {
            return [];
        }
    }

    /**
     * Record a lesson as completed on the backend (fire-and-forget friendly).
     * Silently ignores network errors so local state is always the source of truth offline.
     */
    public async recordLessonComplete(domainId: string, lessonId: string): Promise<void> {
        const auth = AuthService.getInstance();
        if (!auth.currentUser) return;

        const token = (auth as any)._token as string | null;
        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
        };
        if (token) headers['Authorization'] = `Bearer ${token}`;

        return new Promise((resolve) => {
            const http = require('http');
            const body = JSON.stringify({ lesson_id: lessonId, domain_id: domainId });
            const req = http.request(
                {
                    hostname: 'localhost', port: 3000,
                    path: '/api/progress/learn', method: 'POST',
                    headers: { ...headers, 'Content-Length': Buffer.byteLength(body) }
                },
                (res: any) => {
                    res.on('data', () => { }); // drain
                    res.on('end', () => resolve());
                }
            );
            req.on('error', () => resolve()); // never reject — local state is fallback
            req.write(body);
            req.end();
        });
    }

    /** Reorder a list of concept IDs based on the user's adaptive path (weak areas first). */
    public async getAdaptivePath(conceptIds: string[]): Promise<string[]> {
        const auth = AuthService.getInstance();
        if (!auth.currentUser) return conceptIds;

        const token = (auth as any)._token as string | null;
        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
        };
        if (token) headers['Authorization'] = `Bearer ${token}`;

        return new Promise((resolve) => {
            const http = require('http');
            const body = JSON.stringify({ conceptIds });
            const req = http.request(
                {
                    hostname: 'localhost', port: 3000,
                    path: '/api/progress/adaptive-path', method: 'POST',
                    headers: { ...headers, 'Content-Length': Buffer.byteLength(body) }
                },
                (res: any) => {
                    let data = '';
                    res.on('data', (c: any) => data += c);
                    res.on('end', () => {
                        try {
                            if (res.statusCode >= 200 && res.statusCode < 300) {
                                resolve(JSON.parse(data));
                            } else {
                                resolve(conceptIds);
                            }
                        } catch {
                            resolve(conceptIds);
                        }
                    });
                }
            );
            req.on('error', () => resolve(conceptIds));
            req.write(body);
            req.end();
        });
    }
}

