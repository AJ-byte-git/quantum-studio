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
exports.TelemetryService = void 0;
const vscode = __importStar(require("vscode"));
class TelemetryService {
    static _instance;
    isEnabled = false;
    constructor() {
        this.isEnabled = vscode.workspace.getConfiguration('quantumStudio.telemetry').get('enabled', false);
    }
    static getInstance() {
        if (!TelemetryService._instance) {
            TelemetryService._instance = new TelemetryService();
        }
        return TelemetryService._instance;
    }
    logEvent(eventName, properties = {}) {
        if (!this.isEnabled)
            return;
        // In a real scenario, this would send data to a telemetry server
        console.log(`[Telemetry] ${eventName}`, properties);
    }
    logActivation() {
        this.logEvent('extension_activated');
    }
    logDomainSwitch(domainId) {
        this.logEvent('domain_switched', { domainId });
    }
    logLessonCompletion(domainId, lessonId) {
        this.logEvent('lesson_completed', { domainId, lessonId });
    }
}
exports.TelemetryService = TelemetryService;
//# sourceMappingURL=TelemetryService.js.map