/* =========================================================================
   api-keys.js: Settings → AI API Keys and the Chat key selector (V2-F7, 1b).

   - Adding a key: pasting it shows "Checking key…", the extension asks the
     backend which models the key offers (POST /api/ai/models, which also
     validates the key with Google), and a model dropdown fills in with the
     recommended Flash-Lite model preselected. An invalid key shows an error
     and cannot be saved. There is no free-text model field.
   - Saved keys whose model Google no longer offers (e.g. gemini-2.0-flash)
     show a warning with a dropdown to pick a replacement.
   - Labels, model names and errors are user- or server-derived: DOM nodes and
     textContent only.

   - V2-T: a failed load or removal shows its reason above the list
     (`renderKeys(list, error)`, `apiKeyDeleteResult`).

   Messages: in `apiKeyModelsResult`, `apiKeyModelStatus`, `apiKeyAddResult`,
   `apiKeyDeleteResult`; out `apiKeyModels`, `addApiKey`, `deleteApiKey`,
   `apiKeyUpdateModel`.
   ========================================================================= */

(function () {
    'use strict';

    const vscode = window.vscode;
    const $ = (id) => document.getElementById(id);
    const CHECK_DELAY_MS = 400;
    const MIN_KEY_CHARS = 20;

    let keys = [];
    let statuses = {};
    let listError = null;   // V2-T: why the list could not be loaded, or a key could not be removed
    const deleting = new Set();
    let checkTimer = null;
    let checkSeq = 0;
    let checkedKey = null;
    let saving = false;

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function optionLabel(m) {
        return m.displayName + ' · ' + (m.tier === 'paid' ? 'paid' : 'free tier');
    }

    function fillModelSelect(select, models, selected) {
        select.replaceChildren();
        models.forEach((m) => {
            const o = el('option', null, optionLabel(m));
            o.value = m.id;
            select.appendChild(o);
        });
        const pick = selected || (models.find(m => m.recommended) || models[0] || {}).id;
        if (pick) select.value = pick;
    }

    // ── saved keys ───────────────────────────────────────────────────────────

    /** `error` (V2-T): a load failure to show instead of "No keys found." (undefined keeps the current one). */
    function renderKeys(list, error) {
        keys = Array.isArray(list) ? list : [];
        if (error !== undefined) listError = error || null;
        const box = $('api-keys-list');
        if (box) {
            box.replaceChildren();
            if (listError) {
                const note = el('div', 'key-list-error', '⚠ ' + listError);
                note.setAttribute('role', 'alert');
                box.appendChild(note);
            }
            if (keys.length === 0 && !listError) box.appendChild(el('div', 'empty-hint', 'No keys found.'));
            keys.forEach((k, i) => box.appendChild(keyRow(k, i === 0)));
        }
        renderChatSelect();
    }

    function onDeleteResult(msg) {
        deleting.delete(String(msg.id));
        listError = msg.ok ? null : (msg.error || 'The key could not be removed.');
        renderKeys(keys);
    }

    function keyRow(k, isDefault) {
        const row = el('div', 'key-row' + (isDefault ? ' is-default' : ''));
        const main = el('div', 'key-row-main');
        const info = el('div', 'key-row-info');
        const label = el('div', 'key-label', k.label);
        if (isDefault) label.appendChild(el('span', 'key-default-tag', 'DEFAULT'));
        const meta = el('div', 'key-meta', k.provider + (k.model ? ' · ' + k.model : ''));
        const date = k.created_at ? new Date(k.created_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
        const usage = k.usage_count != null ? Number(k.usage_count) : 0;
        const stats = el('div', 'key-stats');
        stats.append(el('span', null, '📅 Added: ' + date), el('span', null, '⚡ Used: ' + usage + ' time' + (usage !== 1 ? 's' : '')));
        info.append(label, meta, stats);
        const del = el('button', 'key-delete', '✕');
        del.setAttribute('type', 'button');
        del.title = 'Remove key';
        del.setAttribute('aria-label', 'Remove key ' + k.label);
        del.disabled = deleting.has(String(k.id));
        del.addEventListener('click', () => {
            deleting.add(String(k.id));
            del.disabled = true;
            vscode.postMessage({ type: 'deleteApiKey', id: k.id });
        });
        main.append(info, del);
        row.appendChild(main);

        const status = statuses[String(k.id)];
        if (status && status.storedModelAvailable === false && Array.isArray(status.models) && status.models.length) {
            const warn = el('div', 'key-model-warning');
            warn.setAttribute('role', 'alert');
            warn.appendChild(el('div', null, '⚠ ' + (k.model || 'The stored model') + ' is no longer offered by Google. Choose another model:'));
            const pickRow = el('div', 'key-model-pick');
            const select = el('select', 'select');
            select.setAttribute('aria-label', 'Replacement model for ' + k.label);
            fillModelSelect(select, status.models);
            const save = el('button', 'btn-primary', 'Use this model');
            save.setAttribute('type', 'button');
            save.addEventListener('click', () => {
                save.disabled = true;
                vscode.postMessage({ type: 'apiKeyUpdateModel', id: k.id, model: select.value });
            });
            pickRow.append(select, save);
            warn.appendChild(pickRow);
            row.appendChild(warn);
        }
        return row;
    }

    function renderChatSelect() {
        const sel = $('chat-key-select');
        if (!sel) return;
        const prev = sel.value;
        sel.replaceChildren();
        const dflt = el('option', null, '⚙️ Default (most recent)');
        dflt.value = '';
        sel.appendChild(dflt);
        keys.forEach((k) => {
            const o = el('option', null, k.label + (k.model ? ' · ' + k.model : ''));
            o.value = String(k.id);
            sel.appendChild(o);
        });
        if (prev && keys.some(k => String(k.id) === prev)) sel.value = prev;
    }

    // ── add-key form ─────────────────────────────────────────────────────────

    function setStatus(text, kind) {
        const s = $('key-model-status');
        if (!s) return;
        s.textContent = text || '';
        s.hidden = !text;
        s.className = 'key-model-status' + (kind ? ' is-' + kind : '');
    }

    function resetModels() {
        checkedKey = null;
        const select = $('key-model-select');
        if (select) { select.replaceChildren(); select.disabled = true; }
        const row = $('key-model-row');
        if (row) row.hidden = true;
        updateSave();
    }

    function updateSave() {
        const save = $('key-save');
        if (!save) return;
        const secret = ($('key-secret') || {}).value || '';
        save.disabled = saving || !checkedKey || checkedKey !== secret.trim() || !($('key-model-select') || {}).value;
    }

    function scheduleCheck() {
        if (checkTimer) clearTimeout(checkTimer);
        const secret = (($('key-secret') || {}).value || '').trim();
        resetModels();
        if (secret.length < MIN_KEY_CHARS) {
            setStatus(secret ? 'Paste the whole key.' : '', null);
            return;
        }
        setStatus('Checking key…', 'busy');
        checkTimer = setTimeout(() => {
            checkTimer = null;
            vscode.postMessage({ type: 'apiKeyModels', requestId: ++checkSeq, key: secret });
        }, CHECK_DELAY_MS);
    }

    function onModelsResult(msg) {
        if (msg.requestId !== checkSeq) return;   // a newer key was pasted
        const secret = (($('key-secret') || {}).value || '').trim();
        if (!msg.ok) {
            resetModels();
            setStatus(msg.error || 'The key could not be checked.', 'error');
            return;
        }
        const models = Array.isArray(msg.models) ? msg.models : [];
        if (models.length === 0) {
            resetModels();
            setStatus('This key offers no text models that Quantum Studio can use.', 'error');
            return;
        }
        const select = $('key-model-select');
        if (select) { fillModelSelect(select, models); select.disabled = false; }
        const row = $('key-model-row');
        if (row) row.hidden = false;
        checkedKey = secret;
        setStatus(msg.source === 'fallback'
            ? 'Google could not be reached to check the key; this is a built-in list of current models.'
            : 'Key OK. Choose a model:', msg.source === 'fallback' ? 'warn' : 'ok');
        updateSave();
    }

    function toggleForm() {
        const form = $('add-key-form');
        if (!form) return;
        const open = form.style.display !== 'none';
        if (open) clearForm();
        form.style.display = open ? 'none' : 'block';
    }

    function clearForm() {
        ['key-label', 'key-secret'].forEach((id) => { const n = $(id); if (n) n.value = ''; });
        if (checkTimer) clearTimeout(checkTimer);
        checkTimer = null;
        checkSeq++;
        saving = false;
        resetModels();
        setStatus('', null);
    }

    function submit() {
        const secret = (($('key-secret') || {}).value || '').trim();
        const model = ($('key-model-select') || {}).value;
        if (!secret || !checkedKey || checkedKey !== secret || !model) {
            setStatus('Paste a key and wait for the model list first.', 'error');
            return;
        }
        const label = (($('key-label') || {}).value || '').trim();
        saving = true;
        updateSave();
        setStatus('Saving…', 'busy');
        vscode.postMessage({ type: 'addApiKey', provider: 'Google Gemini', secretKey: secret, label: label || 'Google Gemini', model });
    }

    function onAddResult(msg) {
        saving = false;
        if (msg.ok) {
            clearForm();
            const form = $('add-key-form');
            if (form) form.style.display = 'none';
        } else {
            setStatus(msg.error || 'The key could not be saved.', 'error');
            updateSave();
        }
    }

    const secretInput = $('key-secret');
    if (secretInput) {
        secretInput.addEventListener('input', scheduleCheck);
        secretInput.addEventListener('paste', () => setTimeout(scheduleCheck, 0));
    }
    const modelSelect = $('key-model-select');
    if (modelSelect) modelSelect.addEventListener('change', updateSave);

    window.addEventListener('message', (event) => {
        const msg = event.data;
        if (!msg) return;
        if (msg.type === 'apiKeyModelsResult') onModelsResult(msg);
        else if (msg.type === 'apiKeyModelStatus') { statuses = msg.statuses || {}; renderKeys(keys); }
        else if (msg.type === 'apiKeyAddResult') onAddResult(msg);
        else if (msg.type === 'apiKeyDeleteResult') onDeleteResult(msg);
    });

    window.apiKeysView = { renderKeys, toggleForm, submit, optionLabel };
})();
