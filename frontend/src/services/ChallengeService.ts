import { AuthService } from './AuthService';

export interface DailyChallenge {
    id: string;
    title: string;
    description: string;
    starter_code: string;
    expected_gates: string[];
}

export class ChallengeService {
    private static _instance: ChallengeService;

    public static getInstance(): ChallengeService {
        if (!ChallengeService._instance) {
            ChallengeService._instance = new ChallengeService();
        }
        return ChallengeService._instance;
    }

    private constructor() { }

    public async getDailyChallenge(): Promise<DailyChallenge | null> {
        const auth = AuthService.getInstance();
        if (!auth.currentUser) return null;
        try {
            const res = await auth.authenticatedGet('/api/challenges/daily');
            return res as DailyChallenge;
        } catch {
            return null;
        }
    }

    public async getStreak(): Promise<number> {
        const auth = AuthService.getInstance();
        if (!auth.currentUser) return 0;
        try {
            const res = await auth.authenticatedGet('/api/challenges/streak');
            return (res as any).streak || 0;
        } catch {
            return 0;
        }
    }
}
