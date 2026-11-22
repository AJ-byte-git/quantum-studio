import * as vscode from 'vscode';
import { errorText } from './UserErrors';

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
     * Logs a failure and tells the user (V2-T, spec T2): an error notification with what went wrong (the backend's
     * error text and code when there is one) and a button to the output channel. For failures that have no inline
     * place to show them; callers with one (a card, a form) render it there instead.
     */
    public report(context: string, error: unknown): void {
        this.log(`Error in ${context}`, error);
        void Promise.resolve(vscode.window.showErrorMessage(`Quantum Studio: ${context} failed: ${errorText(error)}`, 'Show Details'))
            .then((choice) => { if (choice === 'Show Details') this.show(); })
            .catch(() => { });
    }

    /**
     * Wrap a function with an error boundary. A failure is never swallowed: it is logged and reported to the user
     * (`report()`), and the result is `undefined`.
     */
    public async wrap<T>(fn: () => Promise<T>, context: string): Promise<T | undefined> {
        try {
            return await fn();
        } catch (error) {
            this.report(context, error);
            return undefined;
        }
    }
}
