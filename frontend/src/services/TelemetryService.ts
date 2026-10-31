import * as vscode from 'vscode';

export class TelemetryService {
    private static _instance: TelemetryService;
    private isEnabled: boolean = false;

    private constructor() {
        this.isEnabled = vscode.workspace.getConfiguration('quantumStudio.telemetry').get<boolean>('enabled', false);
    }

    public static getInstance(): TelemetryService {
        if (!TelemetryService._instance) {
            TelemetryService._instance = new TelemetryService();
        }
        return TelemetryService._instance;
    }

    public logEvent(eventName: string, properties: { [key: string]: string } = {}) {
        if (!this.isEnabled) return;

        // In a real scenario, this would send data to a telemetry server
        console.log(`[Telemetry] ${eventName}`, properties);
    }

    public logActivation() {
        this.logEvent('extension_activated');
    }

    public logDomainSwitch(domainId: string) {
        this.logEvent('domain_switched', { domainId });
    }

    public logLessonCompletion(domainId: string, lessonId: string) {
        this.logEvent('lesson_completed', { domainId, lessonId });
    }
}
