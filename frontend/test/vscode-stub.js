'use strict';
/**
 * Just enough of the `vscode` API to load the compiled controllers under plain
 * Node. `install()` makes `require('vscode')` return this stub.
 */
const Module = require('module');

class Disposable { constructor(fn) { this.fn = fn; } dispose() { if (this.fn) this.fn(); } }
class Range {
    // (startLine, startChar, endLine, endChar) or (startPosition, endPosition), like vscode.Range.
    constructor(sl, sc, el, ec) {
        if (typeof sl === 'object') { this.start = sl; this.end = sc; return; }
        this.start = { line: sl, character: sc }; this.end = { line: el, character: ec };
    }
}
class Position { constructor(line, character) { this.line = line; this.character = character; } }
class WorkspaceEdit { constructor() { this.edits = []; } replace(uri, range, text) { this.edits.push({ uri, range, text }); } }
const Uri = {
    parse(s) { const str = String(s); return { scheme: str.split(':')[0], path: str.replace(/^[a-z-]+:(\/\/)?/, '/'), toString: () => str }; },
    from({ scheme, path }) { const str = `${scheme}:${path}`; return { scheme, path, toString: () => str }; },
};
class Diagnostic { constructor(range, message, severity) { this.range = range; this.message = message; this.severity = severity; } }
class CodeAction { constructor(title, kind) { this.title = title; this.kind = kind; } }
const DiagnosticSeverity = { Error: 0, Warning: 1, Information: 2, Hint: 3 };
const CodeActionKind = { QuickFix: 'quickfix' };
class ThemeColor { constructor(id) { this.id = id; } }
const OverviewRulerLane = { Left: 1, Center: 2, Right: 4, Full: 7 };
const TextEditorRevealType = { Default: 0, InCenter: 1, InCenterIfOutsideViewport: 2, AtTop: 3 };

class EventEmitter {
    constructor() { this.handlers = []; this.event = h => { this.handlers.push(h); return new Disposable(); }; }
    fire(v) { this.handlers.slice().forEach(h => h(v)); }
    dispose() { this.handlers = []; }
}

function makeEvent() {
    const handlers = [];
    const register = h => { handlers.push(h); return new Disposable(); };
    register.fire = v => handlers.slice().forEach(h => h(v));
    return register;
}

function createStub() {
    const settings = {};
    const collections = [];
    const decorationTypes = [];
    const stub = {
        Disposable, Range, Position, WorkspaceEdit, Uri, Diagnostic, CodeAction, EventEmitter, DiagnosticSeverity, CodeActionKind,
        ThemeColor, OverviewRulerLane, TextEditorRevealType,
        __settings: settings,
        __collections: collections,
        __decorationTypes: decorationTypes,
        languages: {
            createDiagnosticCollection(name) {
                const entries = new Map();
                const c = { name, entries, set(uri, list) { entries.set(uri.toString(), list); }, delete(uri) { entries.delete(uri.toString()); }, dispose() { entries.clear(); } };
                collections.push(c);
                return c;
            },
        },
        workspace: {
            textDocuments: [],
            getConfiguration() { return { get: (key, dflt) => (key in settings ? settings[key] : dflt) }; },
            onDidChangeTextDocument: makeEvent(),
            onDidCloseTextDocument: makeEvent(),
            onDidOpenTextDocument: makeEvent(),
            onDidSaveTextDocument: makeEvent(),
            onDidChangeConfiguration: makeEvent(),
            /** Applied WorkspaceEdits (Agent mode tests); each replace is applied to the matching stub document. */
            appliedEdits: [],
            async applyEdit(edit) {
                stub.workspace.appliedEdits.push(edit);
                for (const e of edit.edits) {
                    const doc = stub.workspace.textDocuments.find(d => d.uri.toString() === e.uri.toString());
                    if (!doc) return false;
                    const a = doc.offsetAt(e.range.start);
                    const b = doc.offsetAt(e.range.end);
                    doc.text = doc.text.slice(0, a) + e.text + doc.text.slice(b);
                    doc.version++;
                }
                return true;
            },
            async openTextDocument(uri) {
                const doc = stub.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
                if (!doc) throw new Error('no such document');
                return doc;
            },
            registerTextDocumentContentProvider() { return new Disposable(); },
        },
        commands: {
            executed: [],
            executeCommand(...args) { stub.commands.executed.push(args); return Promise.resolve(); },
            registerCommand() { return new Disposable(); },
        },
        window: {
            onDidChangeActiveTextEditor: makeEvent(),
            onDidChangeVisibleTextEditors: makeEvent(),
            activeTextEditor: undefined,
            visibleTextEditors: [],
            state: { focused: true },
            onDidChangeWindowState: makeEvent(),
            messages: [],
            showWarningMessage(message, ..._items) { stub.window.messages.push({ level: 'warning', message }); return Promise.resolve(undefined); },
            showInformationMessage(message) { stub.window.messages.push({ level: 'info', message }); return Promise.resolve(undefined); },
            showErrorMessage(message) { stub.window.messages.push({ level: 'error', message }); return Promise.resolve(undefined); },
            shown: [],
            showTextDocument(doc) { stub.window.shown.push(doc); return Promise.resolve(undefined); },
            createTextEditorDecorationType(options) {
                const type = { options, disposed: false, dispose() { this.disposed = true; } };
                decorationTypes.push(type);
                return type;
            },
        },
    };
    return stub;
}

let installed;

/** Idempotent: every test file gets the same stub (the compiled modules hold on to it). */
function install() {
    if (installed) return installed;
    const stub = createStub();
    installed = stub;
    const load = Module._load;
    Module._load = function (request, ...rest) {
        return request === 'vscode' ? stub : load.call(this, request, ...rest);
    };
    return stub;
}

/** A document with `text` (lines joined by \n). */
function makeDoc(text, version = 1, uri = 'file:///a.py') {
    const doc = {
        uri: { toString: () => uri, scheme: uri.split(':')[0], path: uri.replace(/^[a-z]+:\/\//, '') },
        fileName: uri.replace(/^[a-z]+:\/\//, ''),
        languageId: 'python',
        version,
        isClosed: false,
        text,
        get lineCount() { return this.text.split('\n').length; },
        getText() { return this.text; },
        offsetAt(pos) {
            const lines = this.text.split('\n');
            let off = 0;
            for (let i = 0; i < pos.line; i++) off += lines[i].length + 1;
            return off + pos.character;
        },
        positionAt(offset) {
            const before = this.text.slice(0, offset).split('\n');
            return { line: before.length - 1, character: before[before.length - 1].length };
        },
        lineAt(i) {
            const line = this.text.split('\n')[i];
            return { text: line, firstNonWhitespaceCharacterIndex: line.length - line.trimStart().length, range: { end: { character: line.length } } };
        },
    };
    return doc;
}

/** An editor showing `doc`: records decorations and reveals; `selection` is never touched by us. */
function makeEditor(doc) {
    const selection = { anchor: { line: 0, character: 0 }, active: { line: 0, character: 0 } };
    return {
        document: doc,
        selection,
        decorations: new Map(),
        reveals: [],
        setDecorations(type, ranges) { this.decorations.set(type, ranges); },
        revealRange(range, how) { this.reveals.push({ range, how }); },
    };
}

module.exports = { install, makeDoc, makeEditor };
