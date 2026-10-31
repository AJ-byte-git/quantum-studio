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
exports.ProjectService = void 0;
const vscode = __importStar(require("vscode"));
const AuthService_1 = require("./AuthService");
/**
 * ProjectService — auto-syncs the current VS Code workspace to the backend.
 * Called on extension activation and whenever the workspace changes.
 * No user interaction required — projects are tracked automatically.
 */
class ProjectService {
    static _instance;
    static getInstance() {
        if (!ProjectService._instance) {
            ProjectService._instance = new ProjectService();
        }
        return ProjectService._instance;
    }
    constructor() { }
    /**
     * Syncs the currently open workspace folder(s) to the backend.
     * Should be called after successful authentication.
     */
    async syncWorkspace() {
        const auth = AuthService_1.AuthService.getInstance();
        if (!auth.currentUser)
            return;
        const folders = vscode.workspace.workspaceFolders;
        if (!folders || folders.length === 0)
            return;
        for (const folder of folders) {
            try {
                await this._syncFolder(folder.name, folder.uri.fsPath);
            }
            catch (err) {
                // Non-critical — don't surface to user
                console.warn('[ProjectService] Failed to sync folder:', folder.name, err);
            }
        }
    }
    /** Fetch all projects for sidebar display. */
    async getProjects() {
        const auth = AuthService_1.AuthService.getInstance();
        if (!auth.currentUser)
            return [];
        const res = await auth.authenticatedGet('/api/projects');
        return res || [];
    }
    async _syncFolder(name, path) {
        const auth = AuthService_1.AuthService.getInstance();
        const token = auth._token;
        const headers = {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
        };
        if (token)
            headers['Authorization'] = `Bearer ${token}`;
        return new Promise((resolve, reject) => {
            const http = require('http');
            const body = JSON.stringify({ name, path });
            const req = http.request({
                hostname: 'localhost', port: 3000,
                path: '/api/projects/sync', method: 'POST',
                headers: { ...headers, 'Content-Length': Buffer.byteLength(body) }
            }, (res) => {
                let data = '';
                res.on('data', (c) => data += c);
                res.on('end', () => {
                    if (res.statusCode >= 200 && res.statusCode < 300)
                        resolve();
                    else
                        reject(new Error(`HTTP ${res.statusCode}`));
                });
            });
            req.on('error', reject);
            req.write(body);
            req.end();
        });
    }
}
exports.ProjectService = ProjectService;
//# sourceMappingURL=ProjectService.js.map