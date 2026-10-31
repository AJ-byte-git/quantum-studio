"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AnnouncementService = void 0;
/**
 * AnnouncementService — fetches public announcements from the backend.
 * No auth required; non-expired announcements are returned.
 */
class AnnouncementService {
    static _instance;
    static getInstance() {
        if (!AnnouncementService._instance) {
            AnnouncementService._instance = new AnnouncementService();
        }
        return AnnouncementService._instance;
    }
    constructor() { }
    /** Fetch all active, non-expired announcements. */
    async getAnnouncements() {
        return new Promise((resolve) => {
            const http = require('http');
            const req = http.request({
                hostname: 'localhost', port: 3000,
                path: '/api/announcements', method: 'GET',
                headers: { 'Accept': 'application/json' }
            }, (res) => {
                let data = '';
                res.on('data', (c) => data += c);
                res.on('end', () => {
                    try {
                        resolve(JSON.parse(data));
                    }
                    catch {
                        resolve([]);
                    }
                });
            });
            req.on('error', () => resolve([]));
            req.end();
        });
    }
}
exports.AnnouncementService = AnnouncementService;
//# sourceMappingURL=AnnouncementService.js.map