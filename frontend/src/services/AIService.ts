import { AuthService } from './AuthService';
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
        const auth = AuthService.getInstance();
        const token = (auth as any)._token as string | null;
        if (!token) throw new Error('Not authenticated');

        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'Authorization': `Bearer ${token}`,
        };

        const bodyObj: any = { message, code, isSocratic };
        if (apiKeyId) bodyObj.apiKeyId = apiKeyId;
        const body = JSON.stringify(bodyObj);

        return new Promise<{ reply: string; switchedToKey?: string }>((resolve, reject) => {
            const http = require('http');
            const req = http.request(
                {
                    hostname: 'localhost', port: 3000,
                    path: '/api/ai/chat', method: 'POST',
                    headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
                },
                (res: any) => {
                    let data = '';
                    res.on('data', (c: any) => data += c);
                    res.on('end', () => {
                        if (res.statusCode >= 200 && res.statusCode < 300) {
                            try {
                                const parsed = JSON.parse(data);
                                if (typeof parsed.reply === 'string') {
                                    resolve({
                                        reply: parsed.reply,
                                        switchedToKey: parsed.switchedToKey,
                                    });
                                } else {
                                    reject(new Error('AI response missing reply field'));
                                }
                            } catch {
                                reject(new Error('AI response was not valid JSON'));
                            }
                        } else {
                            // Try to parse `error` field for server-side message first.
                            let serverMsg = '';
                            try {
                                const parsed = JSON.parse(data);
                                serverMsg = parsed.error || parsed.message || '';
                            } catch { /* ignore */ }

                            // Use server message if rich (>30 chars), else look up error reference
                            const msg = serverMsg.length > 30
                                ? serverMsg
                                : resolveErrorDescription(res.statusCode);
                            reject(new Error(msg));
                        }
                    });
                }
            );
            req.on('error', (err: any) => reject(new Error(err.message || 'Network error')));
            req.write(body);
            req.end();
        });
    }
}
