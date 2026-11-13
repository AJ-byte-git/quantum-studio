import * as vscode from 'vscode';
import { AuthService, authFetch } from './AuthService';

export interface Project {
    id: string;
    name: string;
    path: string | null;
    description: string | null;
    updated_at: string;
}

/**
 * ProjectService — auto-syncs the current VS Code workspace to the backend.
 * Called on extension activation and whenever the workspace changes.
 * No user interaction required — projects are tracked automatically.
 */
export class ProjectService {
    private static _instance: ProjectService;

    public static getInstance(): ProjectService {
        if (!ProjectService._instance) {
            ProjectService._instance = new ProjectService();
        }
        return ProjectService._instance;
    }

    private constructor() { }

    /**
     * Syncs the currently open workspace folder(s) to the backend.
     * Should be called after successful authentication.
     */
    public async syncWorkspace(): Promise<void> {
        const auth = AuthService.getInstance();
        if (!auth.currentUser) return;

        const folders = vscode.workspace.workspaceFolders;
        if (!folders || folders.length === 0) return;

        for (const folder of folders) {
            try {
                await this._syncFolder(folder.name, folder.uri.fsPath);
            } catch (err) {
                // Non-critical — don't surface to user
                console.warn('[ProjectService] Failed to sync folder:', folder.name, err);
            }
        }
    }

    /** Fetch all projects for sidebar display. */
    public async getProjects(): Promise<Project[]> {
        const auth = AuthService.getInstance();
        if (!auth.currentUser) return [];
        const res = await auth.authenticatedGet('/api/projects');
        return (res as Project[]) || [];
    }

    private async _syncFolder(name: string, path: string): Promise<void> {
        const res = await authFetch('/api/projects/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify({ name, path }),
        });
        if (res.status >= 200 && res.status < 300) return;
        throw new Error(`HTTP ${res.status}`);
    }
}
