import * as vscode from 'vscode';

export class StateManager {
    private static _instance: StateManager;
    private context?: vscode.ExtensionContext;

    private constructor() { }

    public static getInstance(): StateManager {
        if (!StateManager._instance) {
            StateManager._instance = new StateManager();
        }
        return StateManager._instance;
    }

    public setContext(context: vscode.ExtensionContext) {
        this.context = context;
    }

    /**
     * Get value from global state
     */
    public getGlobal<T>(key: string, defaultValue?: T): T | undefined {
        return this.context?.globalState.get<T>(key, defaultValue as T);
    }

    /**
     * Update value in global state
     */
    public async updateGlobal<T>(key: string, value: T): Promise<void> {
        await this.context?.globalState.update(key, value);
    }

    /**
     * Get value from workspace state
     */
    public getWorkspace<T>(key: string, defaultValue?: T): T | undefined {
        return this.context?.workspaceState.get<T>(key, defaultValue as T);
    }

    /**
     * Update value in workspace state
     */
    public async updateWorkspace<T>(key: string, value: T): Promise<void> {
        await this.context?.workspaceState.update(key, value);
    }

    // --- Specific state helpers ---

    /**
     * Returns the user's local offline-cache progress for a domain.
     * When userId is provided, the cache is user-specific (progress_<domain>_<userId>).
     * Falls back to the legacy universal key when userId is absent.
     */
    public getProgress(domainId: string, userId?: string): string[] {
        const key = userId ? `progress_${domainId}_${userId}` : `progress_${domainId}`;
        return this.getGlobal<string[]>(key, []) || [];
    }

    /**
     * Persists a completed lesson to the user-specific local cache.
     * Always pass userId so the cache is isolated per account.
     */
    public async saveProgress(domainId: string, lessonId: string, userId?: string): Promise<void> {
        const progress = this.getProgress(domainId, userId);
        if (!progress.includes(lessonId)) {
            progress.push(lessonId);
            const key = userId ? `progress_${domainId}_${userId}` : `progress_${domainId}`;
            await this.updateGlobal(key, progress);
        }
    }

    public getDisabledDomains(): string[] {
        return this.getGlobal<string[]>('disabled_domains', []) || [];
    }

    public async toggleDomain(domainId: string): Promise<void> {
        const disabled = this.getDisabledDomains();
        const idx = disabled.indexOf(domainId);
        if (idx >= 0) {
            disabled.splice(idx, 1);
        } else {
            disabled.push(domainId);
        }
        await this.updateGlobal('disabled_domains', disabled);
    }

    public isDomainEnabled(domainId: string): boolean {
        return !this.getDisabledDomains().includes(domainId);
    }

    public isFeatureEnabled(featureKey: string): boolean {
        const config = vscode.workspace.getConfiguration('quantumStudio.features');
        return config.get<boolean>(featureKey, true);
    }
}
