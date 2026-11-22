import { AuthService, authFetch, HttpStatusError } from './AuthService';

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

        const res = await authFetch('/api/practice', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify({
                exercise_id: exerciseId,
                domain_id: domainId,
                passed,
                // Only include context_snapshot if provided — avoids sending empty strings
                ...(contextSnapshot ? { context_snapshot: contextSnapshot } : {}),
            }),
        });
        if (res.status >= 200 && res.status < 300) return;
        throw new HttpStatusError(res.status, await res.text());   // the caller shows it (V2-T)
    }
}
