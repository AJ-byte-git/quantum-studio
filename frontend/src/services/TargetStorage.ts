/**
 * What the extension keeps for the Analyze Target switch (V2 spec §8, "F5"): the chosen target, per
 * workspace, in `workspaceState`, so it survives VS Code restarts. The webview owns the logic (it
 * drops a device the backend no longer lists); this class only stores what it is sent, after checking
 * it, and hands it back when the webview (re)loads. A device name is the backend's own identifier, so
 * only `^[A-Za-z0-9_]{1,64}$` is kept; anything else is the Ideal simulator.
 */

/** The ideal simulator (the default) or one of the backend's fake IBM devices. */
export type TargetValue = { type: 'ideal' } | { type: 'device'; name: string };

/** The minimal `vscode.Memento` surface used here (so tests need no VS Code). */
export interface MementoLike {
    get<T>(key: string, defaultValue: T): T;
    update(key: string, value: unknown): Thenable<void>;
}

/** The `workspaceState` key. Versioned so a future format can replace it. */
export const TARGET_KEY = 'quantumStudio.target.v1';

const DEVICE_NAME = /^[A-Za-z0-9_]{1,64}$/;

/** A target from the webview, memento or a request, made safe: the ideal one unless it is a well-formed device. */
export function sanitizeTarget(raw: unknown): TargetValue {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const t = raw as Record<string, unknown>;
        if (t.type === 'device' && typeof t.name === 'string' && DEVICE_NAME.test(t.name)) {
            return { type: 'device', name: t.name };
        }
    }
    return { type: 'ideal' };
}

export class TargetStorage {
    constructor(private readonly memento: MementoLike) { }

    /** The remembered target (the ideal one when nothing usable is stored). */
    get(): TargetValue {
        return sanitizeTarget(this.memento.get<unknown>(TARGET_KEY, undefined));
    }

    /** Remembers *raw* after checking it; the ideal target clears the entry. */
    async save(raw: unknown): Promise<void> {
        const target = sanitizeTarget(raw);
        await this.memento.update(TARGET_KEY, target.type === 'device' ? target : undefined);
    }
}
