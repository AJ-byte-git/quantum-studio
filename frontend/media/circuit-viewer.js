/* =========================================================================
   circuit-viewer.js
   Runs inside the VS Code webview (monitor tab).
   Handles all messages from the extension related to circuit drawing,
   and renders circuits using quantum-viz.js (QuantumViz global).
   ========================================================================= */

(function () {
    'use strict';

    // acquireVsCodeApi() can only be called once per webview — reuse the
    // instance already created by the inline script (assigned to window.vscode).
    const vscode = window.vscode;

    // ── State ──────────────────────────────────────────────────────────────
    let currentCircuits = { autoRender: [], manualRender: [], stale: false };

    // ── DOM references ─────────────────────────────────────────────────────
    const drawerSection   = document.getElementById('drawer-section');
    const drawerLoading   = document.getElementById('drawer-loading');
    const drawerStale     = document.getElementById('drawer-stale');
    const drawerEmpty     = document.getElementById('drawer-empty');
    const drawerList      = document.getElementById('drawer-list');
    const drawerRefreshBtn = document.getElementById('drawer-refresh-btn');

    if (!drawerSection) {
        // Drawer HTML not present in this webview — nothing to do.
        return;
    }

    // ── Refresh button ──────────────────────────────────────────────────────
    if (drawerRefreshBtn) {
        drawerRefreshBtn.addEventListener('click', () => {
            vscode.postMessage({ type: 'refreshCircuits' });
        });
    }

    // ── Message listener ────────────────────────────────────────────────────
    window.addEventListener('message', (event) => {
        const msg = event.data;

        switch (msg.type) {
            case 'drawerShow':
                if (drawerSection) drawerSection.style.display = 'block';
                break;

            case 'drawerLoading':
                setLoading(msg.data);
                break;

            case 'drawerCircuits':
                renderAll(msg.data);
                break;

            case 'drawerRenderSingle':
                renderSingle(msg.data);
                break;

            case 'drawerDisabled':
                showDisabled(msg.reason);
                break;
        }
    });

    // ── Show / hide loading spinner ─────────────────────────────────────────
    function setLoading(isLoading) {
        if (!drawerLoading) return;
        drawerLoading.style.display = isLoading ? 'flex' : 'none';
    }

    // ── Show disabled notice when Python/Qiskit is absent ──────────────────
    function showDisabled(reason) {
        if (!drawerSection) return;
        drawerSection.innerHTML = `
            <div class="drawer-disabled">
                <span class="drawer-disabled-icon">⚠️</span>
                <div class="drawer-disabled-text">${reason || 'Circuit drawer disabled.'}</div>
            </div>`;
    }

    // ── Main render: takes the { autoRender, manualRender, stale? } payload ─
    function renderAll(data) {
        if (!drawerList || !drawerEmpty || !drawerStale) return;

        currentCircuits = data;
        drawerList.innerHTML = '';

        drawerStale.style.display = data.stale ? 'flex' : 'none';

        const all = [...(data.autoRender || []), ...(data.manualRender || [])];

        if (all.length === 0) {
            drawerEmpty.style.display = 'flex';
            drawerList.style.display = 'none';
            return;
        }

        drawerEmpty.style.display = 'none';
        drawerList.style.display = 'flex';

        all.forEach((circuit) => {
            drawerList.appendChild(buildCard(circuit));
        });
    }

    // ── Build a circuit card DOM node ───────────────────────────────────────
    function buildCard(circuit) {
        const card = document.createElement('div');
        card.className = 'drawer-card';
        card.dataset.circuitName = circuit.name;

        card.innerHTML = `
            <div class="drawer-card-header">
                <span class="drawer-card-title">${escapeHtml(circuit.name)}</span>
                <div class="drawer-badges">
                    <span class="drawer-badge">${circuit.num_qubits}q</span>
                    <span class="drawer-badge">${circuit.num_gates} gates</span>
                    <span class="drawer-badge drawer-badge-fw drawer-badge-${circuit.framework}">${circuit.framework}</span>
                </div>
            </div>
            ${circuit.textDraw ? `
            <div class="text-draw-card">
                <div class="text-draw-header">
                    <span class="text-draw-label">Qiskit Text Draw</span>
                    <span class="text-draw-tag">✓ Accurate</span>
                </div>
                <pre class="text-draw-pre">${escapeHtml(circuit.textDraw)}</pre>
            </div>` : `<p class="drawer-error" style="margin:8px">No diagram available for this circuit.</p>`}
        `;

        return card;
    }

    // ── Called when the extension sends a single circuit to render on demand ─
    function renderSingle(circuit) {
        const cards = document.querySelectorAll(`[data-circuit-name="${escapeHtml(circuit.name)}"]`);
        cards.forEach((card) => {
            const newCard = buildCard(circuit);
            card.replaceWith(newCard);
        });
    }

    // ── Render a single circuit diagram ─────────────────────────────────────
    // quantum-viz.js removed — rendering is handled by the text draw block
    // inside buildCard(). This function is kept for the renderSingle path.
    function renderDiagram(circuit, container) {
        container.innerHTML = '';
        if (!circuit.textDraw) {
            container.innerHTML = `<p class="drawer-error">No diagram available for this circuit.</p>`;
        }
        // Text draw is already rendered statically in the card by buildCard()
    }

    // ── Utility: HTML-escape a string ───────────────────────────────────────
    function escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

})();
