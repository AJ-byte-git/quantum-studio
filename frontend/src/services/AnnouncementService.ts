import { backendUrl } from './ExtensionConfig';

export interface Announcement {
    id: string;
    title: string;
    content: string;
    target_role: string;
    created_at: string;
    expires_at: string | null;
}

/**
 * AnnouncementService — fetches public announcements from the backend.
 * No auth required; non-expired announcements are returned. Any failure → an empty list.
 * (The backend has no announcements route mounted today; nothing calls this yet.)
 */
export class AnnouncementService {
    private static _instance: AnnouncementService;

    public static getInstance(): AnnouncementService {
        if (!AnnouncementService._instance) {
            AnnouncementService._instance = new AnnouncementService();
        }
        return AnnouncementService._instance;
    }

    private constructor() { }

    /** Fetch all active, non-expired announcements. */
    public async getAnnouncements(): Promise<Announcement[]> {
        try {
            const res = await fetch(`${backendUrl()}/api/announcements`, {
                headers: { Accept: 'application/json' },
                signal: AbortSignal.timeout(10_000),
            });
            if (!res.ok) return [];
            const data = await res.json();
            return Array.isArray(data) ? data as Announcement[] : [];
        } catch {
            return [];
        }
    }
}
