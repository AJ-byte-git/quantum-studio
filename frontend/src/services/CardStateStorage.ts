/**
 * Which Analyze cards are expanded (V2 spec §12 X-1, V2-T), per workspace in `workspaceState`, so the choice
 * survives VS Code restarts. The webview owns the logic (media/card-collapse.js); this class only stores what it
 * is sent, after checking it, and hands it back when the webview (re)loads. Unknown ops and non-boolean values are
 * dropped; a missing op takes its default there (Simulation expanded, the others collapsed).
 */

import type { MementoLike } from './TargetStorage';

/** The `workspaceState` key. Versioned so a future format can replace it. */
export const CARDS_KEY = 'quantumStudio.analyzeCards.v1';

/** The Analyze card ops (the same list as media/card-collapse.js). */
export const CARD_OPS = ['simulate', 'statevector', 'noise', 'optimize', 'observable', 'equivalence'] as const;

export type CardStates = Partial<Record<(typeof CARD_OPS)[number], boolean>>;

export function sanitizeCardStates(raw: unknown): CardStates {
    const out: CardStates = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    const src = raw as Record<string, unknown>;
    for (const op of CARD_OPS) {
        if (typeof src[op] === 'boolean') out[op] = src[op] as boolean;
    }
    return out;
}

export class CardStateStorage {
    constructor(private readonly memento: MementoLike) { }

    get(): CardStates {
        return sanitizeCardStates(this.memento.get<unknown>(CARDS_KEY, undefined));
    }

    async save(raw: unknown): Promise<void> {
        await this.memento.update(CARDS_KEY, sanitizeCardStates(raw));
    }
}
