"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.AIService = void 0;
const AuthService_1 = require("./AuthService");
const errorRef = __importStar(require("./errorReference.json"));
/**
 * Looks up a human-friendly error description from errorReference.json.
 * Returns a formatted string if found, or a fallback.
 */
function resolveErrorDescription(status) {
    const code = String(status);
    const geminiErrors = errorRef.gemini || {};
    const networkErrors = errorRef.network || {};
    const entry = geminiErrors[code] || networkErrors[code];
    if (!entry)
        return `AI request failed (HTTP ${status}).`;
    let msg = `**${entry.title}** (${status}): ${entry.description}`;
    if (entry.action)
        msg += `\n\n💡 *${entry.action}*`;
    return msg;
}
/**
 * AIService — proxies chat requests through the backend's /api/ai/chat route.
 * The backend resolves the Gemini key + model + prompt context server-side.
 */
class AIService {
    static _instance;
    static getInstance() {
        if (!AIService._instance) {
            AIService._instance = new AIService();
        }
        return AIService._instance;
    }
    constructor() { }
    /**
     * Send a chat message. Throws Error with a user-friendly message on any failure.
     * @param apiKeyId - Optional: ID of the specific API key to use.
     * @returns The AI's reply text, and optional switchedToKey label if a key switch occurred.
     */
    async chat(message, code, isSocratic, apiKeyId) {
        const auth = AuthService_1.AuthService.getInstance();
        const token = auth._token;
        if (!token)
            throw new Error('Not authenticated');
        const headers = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'Authorization': `Bearer ${token}`,
        };
        const bodyObj = { message, code, isSocratic };
        if (apiKeyId)
            bodyObj.apiKeyId = apiKeyId;
        const body = JSON.stringify(bodyObj);
        return new Promise((resolve, reject) => {
            const http = require('http');
            const req = http.request({
                hostname: 'localhost', port: 3000,
                path: '/api/ai/chat', method: 'POST',
                headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
            }, (res) => {
                let data = '';
                res.on('data', (c) => data += c);
                res.on('end', () => {
                    if (res.statusCode >= 200 && res.statusCode < 300) {
                        try {
                            const parsed = JSON.parse(data);
                            if (typeof parsed.reply === 'string') {
                                resolve({
                                    reply: parsed.reply,
                                    switchedToKey: parsed.switchedToKey,
                                });
                            }
                            else {
                                reject(new Error('AI response missing reply field'));
                            }
                        }
                        catch {
                            reject(new Error('AI response was not valid JSON'));
                        }
                    }
                    else {
                        // Try to parse `error` field for server-side message first.
                        let serverMsg = '';
                        try {
                            const parsed = JSON.parse(data);
                            serverMsg = parsed.error || parsed.message || '';
                        }
                        catch { /* ignore */ }
                        // Use server message if rich (>30 chars), else look up error reference
                        const msg = serverMsg.length > 30
                            ? serverMsg
                            : resolveErrorDescription(res.statusCode);
                        reject(new Error(msg));
                    }
                });
            });
            req.on('error', (err) => reject(new Error(err.message || 'Network error')));
            req.write(body);
            req.end();
        });
    }
}
exports.AIService = AIService;
//# sourceMappingURL=AIService.js.map