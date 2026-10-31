import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { StateManager } from '../state/StateManager';

export interface GateData {
    id: string;
    name: string;
    symbol: string;
    arity: number;
    matrix?: string;
    effects?: { [key: string]: string };
    properties?: { [key: string]: string };
    common_uses?: string[];
    warnings?: string[];
    references?: { title: string; url: string }[];
}

export interface DomainData {
    domain_id: string;
    display_name: string;
    language: string;
    entry_points: string[];
    features: {
        hover: boolean;
        syntax_detection: boolean;
        tasks: boolean;
    };
}

export interface ExerciseData {
    id: string;
    domain: string;
    title: string;
    description: string;
    rules: { type: 'contains' | 'regex', pattern: string, message: string }[];
}

export interface CurriculumData {
    domain: string;
    sections: {
        level: string;
        description: string;
        lessons: {
            id: string;
            title: string;
            content_path: string;
            prerequisites: string[];
        }[];
    }[];
}

export class DomainRegistry {
    private static _instance: DomainRegistry;
    private domains: Map<string, DomainData> = new Map();
    private gates: Map<string, Map<string, GateData>> = new Map();
    private curricula: Map<string, CurriculumData> = new Map();
    private exercises: Map<string, ExerciseData[]> = new Map();
    private stateManager: StateManager;

    private constructor(private readonly extensionUri: vscode.Uri) {
        this.stateManager = StateManager.getInstance();
    }

    public static getInstance(extensionUri: vscode.Uri): DomainRegistry {
        if (!DomainRegistry._instance) {
            DomainRegistry._instance = new DomainRegistry(extensionUri);
        }
        return DomainRegistry._instance;
    }

    public async initialize() {
        const dataPath = path.join(this.extensionUri.fsPath, 'frontend', 'data', 'domains');
        if (!fs.existsSync(dataPath)) return;

        const domainDirs = fs.readdirSync(dataPath);

        for (const dir of domainDirs) {
            const domainJsonPath = path.join(dataPath, dir, 'domain.json');
            if (fs.existsSync(domainJsonPath)) {
                const domainData: DomainData = JSON.parse(fs.readFileSync(domainJsonPath, 'utf8'));
                this.domains.set(domainData.domain_id, domainData);

                // Load gates
                const gatesPath = path.join(dataPath, dir, 'gates');
                if (fs.existsSync(gatesPath)) {
                    const gateFiles = fs.readdirSync(gatesPath).filter(f => f.endsWith('.json'));
                    const gateMap = new Map<string, GateData>();
                    for (const file of gateFiles) {
                        const gateData: GateData = JSON.parse(fs.readFileSync(path.join(gatesPath, file), 'utf8'));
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
                    const curriculumData: CurriculumData = JSON.parse(fs.readFileSync(curriculumPath, 'utf8'));
                    this.curricula.set(domainData.domain_id, curriculumData);
                }

                // Load exercises
                const exercisesPath = path.join(dataPath, dir, 'exercises.json');
                if (fs.existsSync(exercisesPath)) {
                    const exercisesData: ExerciseData[] = JSON.parse(fs.readFileSync(exercisesPath, 'utf8'));
                    this.exercises.set(domainData.domain_id, exercisesData);
                }
            }
        }
    }

    public getDomain(domainId: string): DomainData | undefined {
        return this.domains.get(domainId);
    }

    public getGate(domainId: string, gateId: string): GateData | undefined {
        return this.gates.get(domainId)?.get(gateId);
    }

    public getGates(domainId: string): GateData[] {
        const gateMap = this.gates.get(domainId);
        return gateMap ? Array.from(gateMap.values()) : [];
    }

    public getCurriculum(domainId: string): CurriculumData | undefined {
        return this.curricula.get(domainId);
    }

    public getExercises(domainId: string): ExerciseData[] {
        return this.exercises.get(domainId) || [];
    }

    public validateExercise(exerciseId: string, domainId: string, code: string): { success: boolean, feedback: string[] } {
        const exercises = this.getExercises(domainId);
        const ex = exercises.find(e => e.id === exerciseId);
        if (!ex) return { success: false, feedback: ['Exercise not found.'] };

        const feedback: string[] = [];
        let allPassed = true;

        for (const rule of ex.rules) {
            let pass = false;
            if (rule.type === 'contains') {
                pass = code.includes(rule.pattern);
            } else if (rule.type === 'regex') {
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

    public getAllDomains(): DomainData[] {
        return Array.from(this.domains.values());
    }

    public setExtensionContext(context: vscode.ExtensionContext) {
        this.stateManager.setContext(context);
    }

    public getProgress(domainId: string, userId?: string): string[] {
        return this.stateManager.getProgress(domainId, userId);
    }

    public async completeLesson(domainId: string, lessonId: string, userId?: string) {
        await this.stateManager.saveProgress(domainId, lessonId, userId);
    }

    public getDisabledDomains(): string[] {
        return this.stateManager.getDisabledDomains();
    }

    public async toggleDomain(domainId: string) {
        await this.stateManager.toggleDomain(domainId);
    }

    public isDomainEnabled(domainId: string): boolean {
        return this.stateManager.isDomainEnabled(domainId);
    }
}
