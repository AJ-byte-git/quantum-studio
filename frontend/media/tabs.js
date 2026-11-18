/* =========================================================================
   tabs.js: tab bar, compact mode, Settings panel, tab persistence.
   Spec §2.2 (responsive tab bar), §2.4 (Settings panel).
   Uses window.vscode, created once by the inline script.
   ========================================================================= */

(function () {
    'use strict';

    const vscode = window.vscode;
    const bar = document.getElementById('nav-tabs');
    const panel = document.getElementById('settings-panel');
    const backBtn = document.getElementById('settings-back');
    if (!bar) return;

    const tabs = Array.from(bar.querySelectorAll('.tab'));
    const viewIds = tabs.map(t => t.dataset.view);

    // ── State persistence (merges with any existing webview state) ─────────
    function readState() {
        try { return vscode.getState() || {}; } catch { return {}; }
    }
    function patchState(patch) {
        try { vscode.setState(Object.assign({}, readState(), patch)); } catch { /* ignore */ }
    }

    // ── Tab switching ──────────────────────────────────────────────────────
    function switchTab(viewId) {
        if (!viewIds.includes(viewId)) return;
        tabs.forEach(t => {
            const on = t.dataset.view === viewId;
            t.classList.toggle('active', on);
            t.setAttribute('aria-selected', on ? 'true' : 'false');
            t.tabIndex = on ? 0 : -1;
        });
        document.querySelectorAll('.content > .view').forEach(v => {
            v.classList.toggle('active', v.id === viewId + '-view');
        });
        patchState({ activeTab: viewId });
        document.dispatchEvent(new CustomEvent('tabChanged', { detail: { viewId } }));
    }
    // Inline handlers in the provider HTML call this.
    window.switchTab = switchTab;

    function activeTabId() {
        const t = bar.querySelector('.tab.active');
        return t ? t.dataset.view : viewIds[0];
    }
    // Which view is showing (param-strip.js: auto-updates only run for a visible view, V2 F4).
    window.quantumTabs = { active: activeTabId };

    tabs.forEach(t => t.addEventListener('click', () => switchTab(t.dataset.view)));

    // Left/Right (and Home/End) move between tabs (spec §2.2 accessibility).
    bar.addEventListener('keydown', e => {
        const i = tabs.indexOf(document.activeElement);
        if (i < 0) return;
        let next = -1;
        if (e.key === 'ArrowRight') next = (i + 1) % tabs.length;
        else if (e.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = tabs.length - 1;
        if (next < 0) return;
        e.preventDefault();
        switchTab(tabs[next].dataset.view);
        tabs[next].focus();
    });

    // ── Compact mode with overflow guard (spec §2.2) ───────────────────────
    // Icon-only at ≤300px, or above it when any label would be clipped.
    // ResizeObserver callbacks run before paint, so there is no flicker.
    function updateCompact() {
        bar.classList.remove('compact');
        const clipped = Array.from(bar.querySelectorAll('.tab-label'))
            .some(l => l.scrollWidth > l.clientWidth);
        bar.classList.toggle('compact', bar.clientWidth <= 300 || clipped);
    }
    if (typeof ResizeObserver !== 'undefined') {
        new ResizeObserver(updateCompact).observe(document.body);
    }
    updateCompact();
    // Label widths change once the UI / codicon fonts load, without a resize.
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(updateCompact);

    // ── Settings panel (spec §2.4) ─────────────────────────────────────────
    let returnFocus = null;

    function openSettings() {
        if (!panel || !panel.hidden) return;
        returnFocus = document.activeElement;
        panel.hidden = false;
        if (backBtn) backBtn.focus();
    }

    // ← Back: the active tab never changes while the panel is open, so closing
    // the overlay returns to the previously active tab.
    function closeSettings() {
        if (!panel || panel.hidden) return;
        panel.hidden = true;
        const target = (returnFocus && document.body.contains(returnFocus))
            ? returnFocus
            : bar.querySelector('.tab.active');
        if (target && typeof target.focus === 'function') target.focus();
        returnFocus = null;
    }

    window.openSettings = openSettings;
    window.closeSettings = closeSettings;

    if (backBtn) backBtn.addEventListener('click', closeSettings);
    if (panel) {
        panel.addEventListener('keydown', e => {
            if (e.key === 'Escape') { e.preventDefault(); closeSettings(); }
        });
    }

    window.addEventListener('message', event => {
        const msg = event.data;
        if (msg && msg.type === 'showSettings') openSettings();
    });

    // ── Restore last active tab across webview reloads ─────────────────────
    const saved = readState().activeTab;
    switchTab(viewIds.includes(saved) ? saved : activeTabId());
})();
