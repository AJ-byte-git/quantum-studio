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
exports.StateManager = void 0;
const vscode = __importStar(require("vscode"));
class StateManager {
    static _instance;
    context;
    constructor() { }
    static getInstance() {
        if (!StateManager._instance) {
            StateManager._instance = new StateManager();
        }
        return StateManager._instance;
    }
    setContext(context) {
        this.context = context;
    }
    /**
     * Get value from global state
     */
    getGlobal(key, defaultValue) {
        return this.context?.globalState.get(key, defaultValue);
    }
    /**
     * Update value in global state
     */
    async updateGlobal(key, value) {
        await this.context?.globalState.update(key, value);
    }
    /**
     * Get value from workspace state
     */
    getWorkspace(key, defaultValue) {
        return this.context?.workspaceState.get(key, defaultValue);
    }
    /**
     * Update value in workspace state
     */
    async updateWorkspace(key, value) {
        await this.context?.workspaceState.update(key, value);
    }
    // --- Specific state helpers ---
    /**
     * Returns the user's local offline-cache progress for a domain.
     * When userId is provided, the cache is user-specific (progress_<domain>_<userId>).
     * Falls back to the legacy universal key when userId is absent.
     */
    getProgress(domainId, userId) {
        const key = userId ? `progress_${domainId}_${userId}` : `progress_${domainId}`;
        return this.getGlobal(key, []) || [];
    }
    /**
     * Persists a completed lesson to the user-specific local cache.
     * Always pass userId so the cache is isolated per account.
     */
    async saveProgress(domainId, lessonId, userId) {
        const progress = this.getProgress(domainId, userId);
        if (!progress.includes(lessonId)) {
            progress.push(lessonId);
            const key = userId ? `progress_${domainId}_${userId}` : `progress_${domainId}`;
            await this.updateGlobal(key, progress);
        }
    }
    getDisabledDomains() {
        return this.getGlobal('disabled_domains', []) || [];
    }
    async toggleDomain(domainId) {
        const disabled = this.getDisabledDomains();
        const idx = disabled.indexOf(domainId);
        if (idx >= 0) {
            disabled.splice(idx, 1);
        }
        else {
            disabled.push(domainId);
        }
        await this.updateGlobal('disabled_domains', disabled);
    }
    isDomainEnabled(domainId) {
        return !this.getDisabledDomains().includes(domainId);
    }
    isFeatureEnabled(featureKey) {
        const config = vscode.workspace.getConfiguration('quantumStudio.features');
        return config.get(featureKey, true);
    }
}
exports.StateManager = StateManager;
//# sourceMappingURL=StateManager.js.map