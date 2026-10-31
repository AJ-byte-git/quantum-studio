import * as vscode from 'vscode';
import { DomainRegistry, GateData } from './services/DomainRegistry';

export class QuantumHoverProvider implements vscode.HoverProvider {
    constructor(private readonly registry: DomainRegistry) { }

    public provideHover(
        document: vscode.TextDocument,
        position: vscode.Position,
        _token: vscode.CancellationToken
    ): vscode.ProviderResult<vscode.Hover> {
        const range = document.getWordRangeAtPosition(position);
        if (!range) {
            return null;
        }

        const word = document.getText(range);
        const line = document.lineAt(position.line).text;

        // Detect domain and check if enabled
        const text = document.getText();
        const domains = this.registry.getAllDomains();
        const activeDomain = domains.find(dom =>
            this.registry.isDomainEnabled(dom.domain_id) &&
            dom.entry_points.some(ep => text.includes(ep))
        );

        if (!activeDomain) {
            return null;
        }

        const gate = this.registry.getGate(activeDomain.domain_id, word);
        if (gate && line.includes(`${word}(`)) {
            return new vscode.Hover(this.formatGateDoc(gate));
        }

        // Handle class hovers or other concepts (vertical scaling)
        if (word === 'QuantumCircuit' && activeDomain.domain_id === 'quantum') {
            return new vscode.Hover(this.getCircuitDoc());
        }

        return null;
    }

    private formatGateDoc(gate: GateData): vscode.MarkdownString {
        const ms = new vscode.MarkdownString();
        ms.appendMarkdown(`### **${gate.name} (${gate.symbol})**\n\n`);

        if (gate.effects?.summary) {
            ms.appendMarkdown(`${gate.effects.summary}\n\n`);
        }

        if (gate.effects) {
            Object.entries(gate.effects).forEach(([key, value]) => {
                if (key !== 'summary') {
                    const label = key.charAt(0).toUpperCase() + key.slice(1).replace('_', ' ');
                    ms.appendMarkdown(`**${label}:** ${value}\n`);
                }
            });
            ms.appendMarkdown('\n');
        }

        if (gate.matrix) {
            ms.appendMarkdown(`**Matrix Representation:**\n\`\`\`\n${gate.matrix}\n\`\`\`\n\n`);
        }

        if (gate.properties) {
            Object.entries(gate.properties).forEach(([key, value]) => {
                const label = key.charAt(0).toUpperCase() + key.slice(1);
                ms.appendMarkdown(`**${label}:** ${value}\n`);
            });
        }

        if (gate.common_uses && gate.common_uses.length > 0) {
            ms.appendMarkdown(`**Common Uses:** ${gate.common_uses.join(', ')}\n`);
        }

        if (gate.warnings && gate.warnings.length > 0) {
            gate.warnings.forEach(warning => {
                ms.appendMarkdown(`> [!WARNING]\n> ${warning}\n\n`);
            });
        }

        ms.isTrusted = true;
        const commandUri = vscode.Uri.parse(`command:quantum-studio.showDocumentation?${encodeURIComponent(JSON.stringify([gate.id, 'gate']))}`);
        ms.appendMarkdown(`[📖 Discover in Quantum Studio](${commandUri})`);

        return ms;
    }

    private getCircuitDoc(): vscode.MarkdownString {
        const ms = new vscode.MarkdownString();
        ms.appendMarkdown('### **QuantumCircuit**\n\n');
        ms.appendMarkdown('The primary container for your quantum instructions.\n\n');
        ms.appendMarkdown('**Constructor Parameters:**\n');
        ms.appendMarkdown('`QuantumCircuit(num_qubits, num_clbits)`\n\n');
        ms.appendMarkdown('- **num_qubits**: Number of qubits in the circuit.\n');
        ms.appendMarkdown('- **num_clbits**: Number of classical bits for storing measurement results.');
        return ms;
    }
}

