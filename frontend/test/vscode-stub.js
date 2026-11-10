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
    const stub = {
        Disposable, Range, Diagnostic, CodeAction, EventEmitter, DiagnosticSeverity, CodeActionKind,
        __settings: settings,
        __collections: collections,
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
        window: { onDidChangeActiveTextEditor: makeEvent(), onDidChangeVisibleTextEditors: makeEvent() },
    };
    return stub;
}

function install() {
    const stub = createStub();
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

module.exports = { install, makeDoc };
