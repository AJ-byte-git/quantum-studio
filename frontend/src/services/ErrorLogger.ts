import * as vscode from 'vscode';

export class ErrorLogger {
    private static _instance: ErrorLogger;
    private outputChannel: vscode.OutputChannel;

    private constructor() {
        this.outputChannel = vscode.window.createOutputChannel('Quantum Studio Errors');
    }

    public static getInstance(): ErrorLogger {
        if (!ErrorLogger._instance) {
            ErrorLogger._instance = new ErrorLogger();
        }
        return ErrorLogger._instance;
    }

    public log(message: string, error?: any) {
        const timestamp = new Date().toISOString();
        const errorMessage = error instanceof Error ? error.stack || error.message : JSON.stringify(error);

        this.outputChannel.appendLine(`[${timestamp}] ERROR: ${message}`);
        if (errorMessage) {
            this.outputChannel.appendLine(`Details: ${errorMessage}`);
        }

        console.error(`[Quantum Studio] ${message}`, error);
    }

    public show() {
        this.outputChannel.show();
    }

    /**
     * Wrap a function with an error boundary
     */
    public async wrap<T>(fn: () => Promise<T>, context: string): Promise<T | undefined> {
        try {
            return await fn();
        } catch (error) {
            this.log(`Error in ${context}`, error);
            vscode.window.showErrorMessage(`Quantum Studio error in ${context}. See output channel for details.`);
            return undefined;
        }
    }
}
