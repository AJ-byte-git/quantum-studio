import { AuthService } from './AuthService';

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
 * No auth required; non-expired announcements are returned.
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
        return new Promise((resolve) => {
            const http = require('http');
            const req = http.request(
                {
                    hostname: 'localhost', port: 3000,
                    path: '/api/announcements', method: 'GET',
                    headers: { 'Accept': 'application/json' }
                },
                (res: any) => {
                    let data = '';
                    res.on('data', (c: any) => data += c);
                    res.on('end', () => {
                        try { resolve(JSON.parse(data)); }
                        catch { resolve([]); }
                    });
                }
            );
            req.on('error', () => resolve([]));
            req.end();
        });
    }
}
