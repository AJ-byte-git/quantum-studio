/* =========================================================================
   device-map.js: the device map of Analyze (V2 spec §8, "F5", decision F5-1).

   A small coupling graph of the chip, drawn by hand as SVG (DOM calls only: no
   library, no innerHTML). By default it shows the neighbourhood of the qubits the
   circuit uses (used qubits and everything one link away); "Show full map" draws
   the whole chip (a 127-qubit chip is drawn larger than the sidebar and scrolls).

     DeviceMap.create(document, { map, name })  → { root, isFull(), setFull(bool) }

   Used qubits and links are highlighted; a link the snapshot marks unusable is
   dashed. Colours are theme tokens in sidebar.css (.dmap-*), never set here.
   Everything that comes from the server goes in with setAttribute/textContent.
   The positions come from target-model.js (projectMap).
   ========================================================================= */

(function (root) {
    'use strict';

    const SVG_NS = 'http://www.w3.org/2000/svg';
    const M = typeof module !== 'undefined' && module.exports ? require('./target-model.js') : root.TargetModel;
    const HOPS = 1;                   // F5-1: the used qubits + 1 link
    const SIDEBAR_WIDTH = 190;

    function svg(document, tag, attrs, text) {
        const node = document.createElementNS(SVG_NS, tag);
        Object.keys(attrs || {}).forEach(k => node.setAttribute(k, String(attrs[k])));
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function html(document, tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function create(document, { map, name }) {
        const small = M.neighbourhood(map, HOPS);
        const whole = M.neighbourhood(map, 0);
        const canToggle = small.shown < whole.shown;
        let full = !canToggle;

        const figure = html(document, 'div', 'dmap-figure');
        figure.setAttribute('tabindex', '0');   // a scrollable region must be reachable by keyboard
        figure.setAttribute('role', 'group');
        const caption = html(document, 'div', 'analyze-caption dmap-caption');
        const toggle = html(document, 'button', 'link-btn dmap-toggle');
        toggle.setAttribute('type', 'button');
        toggle.hidden = !canToggle;
        const key = html(document, 'div', 'analyze-caption dmap-key');
        [['is-used', 'in use'], ['', 'nearby'], ['is-unusable', 'unusable link']].forEach(([cls, label]) => {
            const item = html(document, 'span', 'dmap-key-item');
            item.appendChild(html(document, 'span', 'dmap-swatch ' + cls));
            item.appendChild(html(document, 'span', undefined, label));
            key.appendChild(item);
        });
        const root_ = html(document, 'div', 'dmap');
        root_.append(figure, caption, key);
        root_.appendChild(toggle);

        // The whole chip is bigger than the sidebar: bring the qubits in use into view instead of the top-left corner.
        function scrollToUsed() {
            const used = lastBox.nodes.filter(n => n.used);
            if (!used.length) return;
            const mean = key => used.reduce((sum, n) => sum + n[key], 0) / used.length;
            figure.scrollLeft = Math.max(0, mean('x') - SIDEBAR_WIDTH / 2);
            figure.scrollTop = Math.max(0, mean('y') - 100);
        }

        let lastBox = { nodes: [] };

        function draw() {
            const view = full ? whole : small;
            const box = M.projectMap(view, map, { width: SIDEBAR_WIDTH, minUnit: full ? 12 : 14 });
            lastBox = box;
            const picture = svg(document, 'svg', {
                viewBox: '0 0 ' + box.width + ' ' + box.height, width: box.width, height: box.height, role: 'img',
                'aria-label': 'Coupling map of ' + name + ': ' + view.shown + ' of ' + whole.shown + ' qubits, those the circuit uses highlighted',
            });
            picture.appendChild(svg(document, 'title', {}, 'Coupling map of ' + name));
            box.links.forEach(l => {
                const line = svg(document, 'line', {
                    x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2,
                    class: 'dmap-edge' + (l.used ? ' is-used' : '') + (l.unusable ? ' is-unusable' : ''),
                });
                const tip = l.a + '–' + l.b + (l.used ? ' (used)' : '') + (l.unusable ? ' (unusable)' : '');
                line.appendChild(svg(document, 'title', {}, 'Link ' + tip));
                picture.appendChild(line);
            });
            box.nodes.forEach(n => {
                const dot = svg(document, 'circle', { cx: n.x, cy: n.y, r: n.used ? box.radius + 1 : box.radius, class: 'dmap-node' + (n.used ? ' is-used' : '') });
                dot.appendChild(svg(document, 'title', {}, 'Qubit ' + n.id + (n.used ? ' (used)' : '')));
                picture.appendChild(dot);
            });
            box.nodes.filter(n => n.used).forEach(n => {
                picture.appendChild(svg(document, 'text', { x: n.x, y: n.y - box.radius - 3, class: 'dmap-label', 'text-anchor': 'middle' }, String(n.id)));
            });
            figure.replaceChildren(picture);
            figure.setAttribute('aria-label', 'Map of ' + name);
            figure.classList.toggle('is-full', full);
            caption.textContent = full
                ? 'The whole chip: ' + whole.shown + ' qubits'
                : 'Showing ' + view.shown + ' of ' + whole.shown + ' qubits: those in use and their neighbours';
            toggle.textContent = full ? 'Show only the nearby qubits' : 'Show full map';
            toggle.setAttribute('aria-pressed', full ? 'true' : 'false');
        }

        toggle.addEventListener('click', () => { full = !full; draw(); if (full) scrollToUsed(); });
        draw();
        return {
            root: root_,
            isFull: () => full,
            setFull(value) { if (canToggle) { full = !!value; draw(); } },
        };
    }

    const api = { create, SIDEBAR_WIDTH };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.DeviceMap = api;
})(typeof window !== 'undefined' ? window : this);
