'use strict';
/**
 * Just enough of the `vscode` API to load the compiled controllers under plain
 * Node. `install()` makes `require('vscode')` return this stub.
 */
const Module = require('module');

class Disposable { constructor(fn) { this.fn = fn; } dispose() { if (this.fn) this.fn(); } }
class Range { constructor(sl, sc, el, ec) { this.start = { line: sl, character: sc }; this.end = { line: el, character: ec }; } }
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
        Disposable, Range, Diagnostic, CodeAction, EventEmitter, DiagnosticSeverity, CodeActionKind,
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
        },
        window: {
            onDidChangeActiveTextEditor: makeEvent(),
            onDidChangeVisibleTextEditors: makeEvent(),
            activeTextEditor: undefined,
            visibleTextEditors: [],
            state: { focused: true },
            onDidChangeWindowState: makeEvent(),
            messages: [],
            showWarningMessage(message, ...items) { stub.window.messages.push({ level: 'warning', message }); return Promise.resolve(undefined); },
            showInformationMessage(message) { stub.window.messages.push({ level: 'info', message }); return Promise.resolve(undefined); },
            showErrorMessage(message) { stub.window.messages.push({ level: 'error', message }); return Promise.resolve(undefined); },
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
        uri: { toString: () => uri },
        languageId: 'python',
        version,
        isClosed: false,
        text,
        get lineCount() { return this.text.split('\n').length; },
        getText() { return this.text; },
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
