import { AuthService, authFetch, HttpStatusError } from './AuthService';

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
     * Record a lesson as completed on the backend. The lesson is already completed locally (the local state is the
     * fallback offline); a failure rejects so the caller can tell the user it was not saved (V2-T).
     */
    public async recordLessonComplete(domainId: string, lessonId: string): Promise<void> {
        const auth = AuthService.getInstance();
        if (!auth.currentUser) return;

        const res = await authFetch('/api/progress/learn', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify({ lesson_id: lessonId, domain_id: domainId }),
        });
        const body = await res.text();
        if (!res.ok) throw new HttpStatusError(res.status, body);
    }

    /** Reorder a list of concept IDs based on the user's adaptive path (weak areas first). */
    public async getAdaptivePath(conceptIds: string[]): Promise<string[]> {
        const auth = AuthService.getInstance();
        if (!auth.currentUser) return conceptIds;

        try {
            const res = await authFetch('/api/progress/adaptive-path', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                body: JSON.stringify({ conceptIds }),
            });
            if (res.status >= 200 && res.status < 300) {
                return JSON.parse(await res.text());
            }
        } catch {
            // fall through: keep the caller's order
        }
        return conceptIds;
    }
}

