"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ChallengeService = void 0;
const AuthService_1 = require("./AuthService");
class ChallengeService {
    static _instance;
    static getInstance() {
        if (!ChallengeService._instance) {
            ChallengeService._instance = new ChallengeService();
        }
        return ChallengeService._instance;
    }
    constructor() { }
    async getDailyChallenge() {
        const auth = AuthService_1.AuthService.getInstance();
        if (!auth.currentUser)
            return null;
        try {
            const res = await auth.authenticatedGet('/api/challenges/daily');
            return res;
        }
        catch {
            return null;
        }
    }
    async getStreak() {
        const auth = AuthService_1.AuthService.getInstance();
        if (!auth.currentUser)
            return 0;
        try {
            const res = await auth.authenticatedGet('/api/challenges/streak');
            return res.streak || 0;
        }
        catch {
            return 0;
        }
    }
}
exports.ChallengeService = ChallengeService;
//# sourceMappingURL=ChallengeService.js.map