import { authFetch, BackendUnavailableError, NotAuthenticatedError } from './AuthService';
import { errorText } from './UserErrors';
import * as errorRef from './errorReference.json';

/**
 * Looks up a human-friendly error description from errorReference.json.
 * Returns a formatted string if found, or a fallback.
 */
function resolveErrorDescription(status: number): string {
    const code = String(status);
    const geminiErrors = (errorRef as any).gemini || {};
    const networkErrors = (errorRef as any).network || {};
    const entry = geminiErrors[code] || networkErrors[code];
    if (!entry) return `AI request failed (HTTP ${status}).`;
    let msg = `**${entry.title}** (${status}): ${entry.description}`;
    if (entry.action) msg += `\n\n💡 *${entry.action}*`;
    return msg;
}

/**
 * AIService — proxies chat requests through the backend's /api/ai/chat route.
 * The backend resolves the Gemini key + model + prompt context server-side.
 */
export class AIService {
    private static _instance: AIService;

    public static getInstance(): AIService {
        if (!AIService._instance) {
            AIService._instance = new AIService();
        }
        return AIService._instance;
    }

    private constructor() { }

    /**
     * Send a chat message. Throws Error with a user-friendly message on any failure.
     * @param apiKeyId - Optional: ID of the specific API key to use.
     * @returns The AI's reply text, and optional switchedToKey label if a key switch occurred.
     */
    public async chat(
        message: string,
        code: string,
        isSocratic: boolean,
        apiKeyId?: string
    ): Promise<{ reply: string; switchedToKey?: string }> {
        const bodyObj: any = { message, code, isSocratic };
        if (apiKeyId) bodyObj.apiKeyId = apiKeyId;

        let res: Response;
        try {
            res = await authFetch('/api/ai/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                body: JSON.stringify(bodyObj),
            });
        } catch (err: any) {
            if (err instanceof NotAuthenticatedError) throw new Error('Not authenticated');
            if (err instanceof BackendUnavailableError) throw new Error(err.message);
            throw new Error(errorText(err));   // e.g. "Cannot reach the Quantum Studio backend at … (ECONNREFUSED)" (V2-T)
        }

        const data = await res.text();
        if (res.status >= 200 && res.status < 300) {
            try {
                const parsed = JSON.parse(data);
                if (typeof parsed.reply === 'string') {
                    return { reply: parsed.reply, switchedToKey: parsed.switchedToKey };
                }
            } catch {
                throw new Error('AI response was not valid JSON');
            }
            throw new Error('AI response missing reply field');
        }

        // Try to parse `error` field for server-side message first.
        let serverMsg = '';
        try {
            const parsed = JSON.parse(data);
            serverMsg = parsed.error || parsed.message || '';
        } catch { /* ignore */ }

        // Use server message if rich (>30 chars), else look up error reference
        throw new Error(serverMsg.length > 30 ? serverMsg : resolveErrorDescription(res.status));
    }
}
