'use strict';
/**
 * A minimal DOM for running media/circuit-views.js under plain Node: any id
 * resolves to an element, and only the calls the script makes are supported.
 */
class FakeClassList {
    constructor(owner) { this.owner = owner; this.set = new Set(); }
    add(...c) { c.forEach(x => this.set.add(x)); }
    remove(...c) { c.forEach(x => this.set.delete(x)); }
    toggle(c, on) { const want = on === undefined ? !this.set.has(c) : !!on; if (want) this.set.add(c); else this.set.delete(c); return want; }
    contains(c) { return this.set.has(c); }
}

class FakeNode {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.children = [];
        this.parent = null;
        this.hidden = false;
        this.dataset = {};
        this.style = {};
        this.attrs = {};
        this.handlers = {};
        this.classList = new FakeClassList(this);
        this._text = '';
        this.title = '';
        this.isConnected = true;
        this.value = '';
    }
    set className(v) { this.classList.set = new Set(String(v).split(/\s+/).filter(Boolean)); }
    get className() { return [...this.classList.set].join(' '); }
    set textContent(v) { this._text = String(v); this.children = []; }
    get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    get firstChild() { return this.children[0] || null; }
    get childElementCount() { return this.children.filter(c => !c.isText).length; }
    appendChild(c) { if (c.isFragment) { c.children.forEach(x => this.appendChild(x)); return c; } c.parent = this; this.children.push(c); return c; }
    append(...cs) { cs.forEach(c => this.appendChild(c)); }
    replaceChildren(...cs) { this.children = []; this._text = ''; cs.forEach(c => this.appendChild(c)); }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k]; }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(type, fn) { (this.handlers[type] = this.handlers[type] || []).push(fn); }
    click() { (this.handlers.click || []).forEach(h => h({ target: this, type: 'click' })); }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    closest() { return null; }
    focus() {}
    /** All descendants (depth first) satisfying `pred`. */
    find(pred, out = []) { this.children.forEach(c => { if (pred(c)) out.push(c); c.find && c.find(pred, out); }); return out; }
}
class FakeText { constructor(t) { this.isText = true; this._text = String(t); this.children = []; } get textContent() { return this._text; } }
class FakeFragment extends FakeNode { constructor() { super('#fragment'); this.isFragment = true; } }

function createEnvironment() {
    const byId = new Map();
    const posted = [];
    const windowHandlers = {};
    const documentHandlers = {};
    let webviewState;
    const document = {
        body: new FakeNode('body'),
        getElementById(id) { if (!byId.has(id)) { const n = new FakeNode('div'); n.id = id; byId.set(id, n); } return byId.get(id); },
        createElement: tag => new FakeNode(tag),
        createTextNode: t => new FakeText(t),
        createDocumentFragment: () => new FakeFragment(),
        querySelectorAll: () => [],
        addEventListener(type, fn) { (documentHandlers[type] = documentHandlers[type] || []).push(fn); },
        dispatchEvent(ev) { (documentHandlers[ev.type] || []).forEach(h => h(ev)); return true; },
    };
    const window = {
        vscode: {
            postMessage: m => posted.push(m),
            getState: () => webviewState,
            setState: s => { webviewState = s; },
        },
        addEventListener(type, fn) { (windowHandlers[type] = windowHandlers[type] || []).push(fn); },
    };
    /** Deliver a message from the extension to the webview. */
    const send = data => (windowHandlers.message || []).forEach(h => h({ data }));
    return { document, window, posted, send, byId };
}

module.exports = { createEnvironment };
