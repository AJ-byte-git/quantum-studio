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
exports.DomainRegistry = void 0;
const path = __importStar(require("path"));
const fs = __importStar(require("fs"));
const StateManager_1 = require("../state/StateManager");
class DomainRegistry {
    extensionUri;
    static _instance;
    domains = new Map();
    gates = new Map();
    curricula = new Map();
    exercises = new Map();
    stateManager;
    constructor(extensionUri) {
        this.extensionUri = extensionUri;
        this.stateManager = StateManager_1.StateManager.getInstance();
    }
    static getInstance(extensionUri) {
        if (!DomainRegistry._instance) {
            DomainRegistry._instance = new DomainRegistry(extensionUri);
        }
        return DomainRegistry._instance;
    }
    async initialize() {
        const dataPath = path.join(this.extensionUri.fsPath, 'frontend', 'data', 'domains');
        if (!fs.existsSync(dataPath))
            return;
        const domainDirs = fs.readdirSync(dataPath);
        for (const dir of domainDirs) {
            const domainJsonPath = path.join(dataPath, dir, 'domain.json');
            if (fs.existsSync(domainJsonPath)) {
                const domainData = JSON.parse(fs.readFileSync(domainJsonPath, 'utf8'));
                this.domains.set(domainData.domain_id, domainData);
                // Load gates
                const gatesPath = path.join(dataPath, dir, 'gates');
                if (fs.existsSync(gatesPath)) {
                    const gateFiles = fs.readdirSync(gatesPath).filter(f => f.endsWith('.json'));
                    const gateMap = new Map();
                    for (const file of gateFiles) {
                        const gateData = JSON.parse(fs.readFileSync(path.join(gatesPath, file), 'utf8'));
                        // Only add to gate toolbox if it has a valid ID (distinguishes gates from lesson-aggregators)
                        if (gateData.id) {
                            gateMap.set(gateData.id, gateData);
                        }
                    }
                    this.gates.set(domainData.domain_id, gateMap);
                }
                // Load curriculum
                const curriculumPath = path.join(dataPath, dir, 'curriculum.json');
                if (fs.existsSync(curriculumPath)) {
                    const curriculumData = JSON.parse(fs.readFileSync(curriculumPath, 'utf8'));
                    this.curricula.set(domainData.domain_id, curriculumData);
                }
                // Load exercises
                const exercisesPath = path.join(dataPath, dir, 'exercises.json');
                if (fs.existsSync(exercisesPath)) {
                    const exercisesData = JSON.parse(fs.readFileSync(exercisesPath, 'utf8'));
                    this.exercises.set(domainData.domain_id, exercisesData);
                }
            }
        }
    }
    getDomain(domainId) {
        return this.domains.get(domainId);
    }
    getGate(domainId, gateId) {
        return this.gates.get(domainId)?.get(gateId);
    }
    getGates(domainId) {
        const gateMap = this.gates.get(domainId);
        return gateMap ? Array.from(gateMap.values()) : [];
    }
    getCurriculum(domainId) {
        return this.curricula.get(domainId);
    }
    getExercises(domainId) {
        return this.exercises.get(domainId) || [];
    }
    validateExercise(exerciseId, domainId, code) {
        const exercises = this.getExercises(domainId);
        const ex = exercises.find(e => e.id === exerciseId);
        if (!ex)
            return { success: false, feedback: ['Exercise not found.'] };
        const feedback = [];
        let allPassed = true;
        for (const rule of ex.rules) {
            let pass = false;
            if (rule.type === 'contains') {
                pass = code.includes(rule.pattern);
            }
            else if (rule.type === 'regex') {
                const regex = new RegExp(rule.pattern);
                pass = regex.test(code);
            }
            if (!pass) {
                feedback.push(rule.message);
                allPassed = false;
            }
        }
        return { success: allPassed, feedback };
    }
    getAllDomains() {
        return Array.from(this.domains.values());
    }
    setExtensionContext(context) {
        this.stateManager.setContext(context);
    }
    getProgress(domainId, userId) {
        return this.stateManager.getProgress(domainId, userId);
    }
    async completeLesson(domainId, lessonId, userId) {
        await this.stateManager.saveProgress(domainId, lessonId, userId);
    }
    getDisabledDomains() {
        return this.stateManager.getDisabledDomains();
    }
    async toggleDomain(domainId) {
        await this.stateManager.toggleDomain(domainId);
    }
    isDomainEnabled(domainId) {
        return this.stateManager.isDomainEnabled(domainId);
    }
}
exports.DomainRegistry = DomainRegistry;
//# sourceMappingURL=DomainRegistry.js.map