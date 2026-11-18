/* =========================================================================
   observable-parser.js: client-side check of an observable (V2 spec §7, "F4").

   No DOM here, so it runs under plain Node for the unit tests
   (frontend/test/parameters.test.js). It mirrors the rules and messages of
   the runner's `qiskit-runner/observable.py`, which is the source of truth
   (the runner's message wins when the two ever differ): this copy only gives
   instant feedback before a request is sent.

   An observable is a sum of terms; a term is an optional REAL coefficient and
   a Pauli string in one of two forms, chosen automatically (no mixing):

     dense  (Qiskit order)  ZZ   0.5*XX + 0.5*ZI    one label per term, one
                            letter per qubit, the RIGHTMOST letter is qubit 0
     sparse                 Z0 Z1   0.5*X0 - 0.25*Z1 Y2   factors <P><qubit>
                            separated by spaces or '*'; a qubit once per term

   P is one of I X Y Z (capitals). Limits: 1,000 characters, 64 terms.

   parse(text, numQubits) → { ok: true, form, labels, coefficients, terms }
                          | { ok: false, error }
   `labels` are Qiskit dense labels (rightmost = qubit 0).
   ========================================================================= */

(function (root) {
    'use strict';

    const MAX_CHARS = 1000;
    const MAX_TERMS = 64;
    const PAULIS = 'IXYZ';

    const NUMBER = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
    const WORD = /[A-Za-z_][A-Za-z0-9_]*/y;
    const DENSE = /^[A-Za-z]+$/;
    const SPARSE = /^([A-Za-z])([0-9]+)$/;

    /** A parse failure: thrown inside, returned as `{ ok: false, error }` by parse(). */
    class Invalid extends Error {}
    const invalid = message => new Invalid(message);

    const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

    function match(re, text, i) {
        re.lastIndex = i;
        const m = re.exec(text);
        return m && m.index === i ? m[0] : null;
    }

    /** `[{ kind, text, pos }]`, kind: 'num' | 'word' | '+' | '-' | '*'. */
    function tokens(text) {
        const out = [];
        let i = 0;
        while (i < text.length) {
            const ch = text[i];
            if (/\s/.test(ch)) { i++; continue; }
            if (ch === '+' || ch === '-' || ch === '*') { out.push({ kind: ch, text: ch, pos: i }); i++; continue; }
            const num = match(NUMBER, text, i);
            if (num !== null) {
                const next = text.charAt(i + num.length);
                if (next === 'j' || next === 'J') {
                    throw invalid('Complex coefficients are not supported: use real numbers only (found \'' + text.slice(i, i + num.length + 1) + '\').');
                }
                out.push({ kind: 'num', text: num, pos: i });
                i += num.length;
                continue;
            }
            const word = match(WORD, text, i);
            if (word !== null) { out.push({ kind: 'word', text: word, pos: i }); i += word.length; continue; }
            throw invalid('Unexpected character \'' + ch + '\' at position ' + (i + 1) + '.');
        }
        return out;
    }

    /** `[{ coefficient, words }]`: the grammar above, before any circuit-size checks. */
    function parseTerms(text) {
        const toks = tokens(text);
        if (!toks.length) throw invalid('Enter an observable, e.g. ZZ or Z0 Z1.');
        const terms = [];
        let i = 0;
        while (i < toks.length) {
            let sign = 1;
            if (toks[i].kind === '+' || toks[i].kind === '-') { sign = toks[i].kind === '-' ? -1 : 1; i++; }
            let coefficient = 1;
            if (i < toks.length && toks[i].kind === 'num') {
                coefficient = Number(toks[i].text);
                if (!Number.isFinite(coefficient)) throw invalid('Coefficient \'' + toks[i].text + '\' is too large.');
                i++;
                if (i < toks.length && toks[i].kind === '*') i++;
            }
            const words = [];
            while (i < toks.length && toks[i].kind === 'word') {
                words.push(toks[i].text);
                i++;
                if (i < toks.length && toks[i].kind === '*') {
                    i++;
                    if (i >= toks.length || toks[i].kind !== 'word') {
                        throw invalid('A \'*\' must be followed by a Pauli factor (e.g. Z0) or a label.');
                    }
                }
            }
            if (!words.length) {
                if (i < toks.length) {
                    throw invalid('Unexpected \'' + toks[i].text + '\' at position ' + (toks[i].pos + 1) + ': a term needs a Pauli label or factors.');
                }
                throw invalid('The expression ends without a Pauli label or factor.');
            }
            terms.push({ coefficient: sign * coefficient, words });
            if (i < toks.length && toks[i].kind !== '+' && toks[i].kind !== '-') {
                throw invalid('Unexpected \'' + toks[i].text + '\' at position ' + (toks[i].pos + 1) + ': separate terms with + or -.');
            }
        }
        if (terms.length > MAX_TERMS) throw invalid('Too many terms (' + terms.length + '); the limit is ' + MAX_TERMS + '.');
        return terms;
    }

    function denseLabel(word, n) {
        const bad = Array.from(word).find(c => !PAULIS.includes(c));
        if (bad !== undefined) {
            throw invalid('Unknown Pauli letter \'' + bad + '\' in label \'' + word + '\': use the capital letters I, X, Y or Z.');
        }
        if (word.length !== n) {
            throw invalid('Label \'' + word + '\' has ' + plural(word.length, 'letter') + ' but the circuit has ' + plural(n, 'qubit')
                + '. Qiskit labels need one letter per qubit (rightmost = qubit 0), or write per-qubit factors like Z0 Z1.');
        }
        return word;
    }

    function sparseLabel(words, n) {
        const chars = new Array(n).fill('I');
        const seen = new Set();
        words.forEach(word => {
            const m = SPARSE.exec(word);
            const letter = m[1];
            const index = Number(m[2]);
            if (!PAULIS.includes(letter)) {
                throw invalid('Unknown Pauli letter \'' + letter + '\' in \'' + word + '\': use the capital letters I, X, Y or Z.');
            }
            if (index >= n) {
                const valid = n === 1 ? 'only qubit 0 exists' : 'valid indices are 0–' + (n - 1);
                throw invalid('Qubit index ' + m[2].replace(/^0+(?=\d)/, '') + ' in \'' + word + '\' is out of range: the circuit has ' + plural(n, 'qubit') + ' (' + valid + ').');
            }
            if (seen.has(index)) {
                throw invalid('Qubit ' + index + ' appears more than once in one term (\'' + words.join(' ') + '\'). Use one factor per qubit, or split the term.');
            }
            seen.add(index);
            chars[n - 1 - index] = letter;   // Qiskit labels: the rightmost letter is qubit 0
        });
        return chars.join('');
    }

    function parse(text, numQubits) {
        try {
            const n = Number(numQubits);
            if (typeof text !== 'string' || !text.trim()) throw invalid('Enter an observable, e.g. ZZ or Z0 Z1.');
            if (Array.from(text).length > MAX_CHARS) {
                throw invalid('The observable is too long (' + Array.from(text).length.toLocaleString('en-US') + ' characters; the limit is ' + MAX_CHARS.toLocaleString('en-US') + ').');
            }
            if (!Number.isInteger(n) || n < 1) throw invalid('The circuit has no qubits, so there is nothing to measure an observable on.');
            const terms = parseTerms(text);

            const forms = new Set();
            terms.forEach(t => t.words.forEach(word => {
                if (SPARSE.test(word)) forms.add('sparse');
                else if (DENSE.test(word)) forms.add('dense');
                else throw invalid('Cannot read \'' + word + '\'. Write a dense label like ZZ, or per-qubit factors like Z0 Z1.');
            }));
            if (forms.size > 1) throw invalid('This mixes dense labels (like ZZ) with per-qubit factors (like Z0). Use one form.');
            const form = Array.from(forms)[0];

            const labels = [];
            const coefficients = [];
            terms.forEach(t => {
                if (form === 'dense') {
                    if (t.words.length !== 1) {
                        throw invalid('Found several labels in one term (\'' + t.words.join(' ') + '\'): separate terms with + or -.');
                    }
                    labels.push(denseLabel(t.words[0], n));
                } else {
                    labels.push(sparseLabel(t.words, n));
                }
                coefficients.push(t.coefficient);
            });
            return { ok: true, form, labels, coefficients, terms: labels.length };
        } catch (err) {
            if (err instanceof Invalid) return { ok: false, error: err.message };
            throw err;
        }
    }

    const api = { MAX_CHARS, MAX_TERMS, parse };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ObservableParser = api;
})(typeof window !== 'undefined' ? window : this);
