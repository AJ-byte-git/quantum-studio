/* =========================================================================
   sweep-chart.js: the sweep line chart of the Observable card
   (V2 spec §7, "F4"). Drawn by hand as SVG: no chart library.

   - `layout`, `niceTicks`, `summarize` and the formatters are pure, so they
     run under plain Node for the unit tests (frontend/test/parameters.test.js).
   - `create(doc, options)` builds the chart with DOM APIs only
     (`createElementNS`, `setAttribute`, `textContent`): never `innerHTML`.
     The parameter's name, which comes from the user's code, is only ever
     set as text.
   - Colours come from CSS classes in sidebar.css (theme tokens), never
     from here. Sizes are in px of the real width: the owner calls
     `resize(width)` when the sidebar changes (narrowest supported ~220 px),
     so text never shrinks with the viewBox.

   Interaction: hovering moves the readout to the nearest point; the chart is
   one tab stop: ←/→ move between points, Home/End jump to the ends, Escape
   clears. The readout reads `θ = 1.047, ⟨O⟩ = 0.500`, is drawn next to the
   point and repeated as text under the chart (aria-live). `setMarker(x)`
   draws the current slider value as a vertical line (null hides it).
   ========================================================================= */

(function (root) {
    'use strict';

    const SVG_NS = 'http://www.w3.org/2000/svg';
    const MINUS = '−';
    const HEIGHT = 150;
    const MARGIN = { top: 8, right: 10, bottom: 22, left: 40 };
    const MIN_WIDTH = 180;

    const isNum = x => typeof x === 'number' && Number.isFinite(x);

    /** `1.047`, `−0.5` (3 decimals at most, no trailing zeros unless `fixed`). */
    function formatNumber(v, fixed) {
        if (!isNum(v)) return '—';
        const r = Math.round(v * 1000) / 1000;
        const text = fixed ? Math.abs(r).toFixed(3) : String(Math.abs(r));
        return (r < 0 ? MINUS : '') + (r === 0 && !fixed ? '0' : text);
    }

    /** The readout of one point, e.g. `θ = 1.047, ⟨O⟩ = 0.500`. */
    function pointText(parameter, point) {
        return parameter + ' = ' + formatNumber(point.value) + ', ⟨O⟩ = ' + formatNumber(point.expectation, true);
    }

    /** "Nice" tick values covering [min, max] (about `count` of them, 1-2-5 steps). */
    function niceTicks(min, max, count) {
        const want = Math.max(2, count || 5);
        const span = max - min;
        if (!(span > 0) || !isNum(span)) return [min];
        const rough = span / (want - 1);
        const pow = Math.pow(10, Math.floor(Math.log10(rough)));
        const f = rough / pow;
        const step = (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * pow;
        const first = Math.ceil(min / step - 1e-9) * step;
        const ticks = [];
        for (let t = first; t <= max + step * 1e-9; t += step) ticks.push(Math.abs(t) < step * 1e-9 ? 0 : Number(t.toPrecision(12)));
        return ticks;
    }

    /** Decimals needed to show every tick (≤ 3). */
    function tickDecimals(ticks) {
        let d = 0;
        ticks.forEach(t => {
            for (let k = 0; k <= 3; k++) {
                if (Math.abs(t * Math.pow(10, k) - Math.round(t * Math.pow(10, k))) < 1e-9) { d = Math.max(d, k); return; }
            }
            d = 3;
        });
        return d;
    }

    function formatTick(t, decimals) {
        const text = Math.abs(t).toFixed(decimals);
        return (t < 0 && Number(text) !== 0 ? MINUS : '') + text;
    }

    /** x and y ranges of the points; y is padded, and widened when the curve is flat. */
    function extent(points) {
        const xs = points.map(p => p.value);
        const ys = points.map(p => p.expectation);
        const xMin = Math.min(...xs);
        const xMax = Math.max(...xs);
        let yMin = Math.min(...ys);
        let yMax = Math.max(...ys);
        if (yMax - yMin < 1e-9) {
            const pad = Math.max(0.5, Math.abs(yMax) * 0.1);
            yMin -= pad;
            yMax += pad;
        } else {
            const pad = (yMax - yMin) * 0.08;
            yMin -= pad;
            yMax += pad;
        }
        return { xMin, xMax, yMin, yMax };
    }

    /**
     * Pixel layout for `points` in a chart `width` wide: scales, ticks and the
     * plot area. Pure.
     */
    function layout(points, width, height) {
        const w = Math.max(MIN_WIDTH, Math.round(width || MIN_WIDTH));
        const h = height || HEIGHT;
        const e = extent(points);
        const plot = { x0: MARGIN.left, x1: w - MARGIN.right, y0: MARGIN.top, y1: h - MARGIN.bottom };
        const xSpan = e.xMax - e.xMin || 1;
        const ySpan = e.yMax - e.yMin || 1;
        const sx = x => plot.x0 + ((x - e.xMin) / xSpan) * (plot.x1 - plot.x0);
        const sy = y => plot.y1 - ((y - e.yMin) / ySpan) * (plot.y1 - plot.y0);
        const xTicks = niceTicks(e.xMin, e.xMax, w < 260 ? 4 : 5);
        const yTicks = niceTicks(e.yMin, e.yMax, 5);
        return { width: w, height: h, plot, extent: e, sx, sy, xTicks, yTicks };
    }

    /**
     * The accessible summary: `{ text, min, max }`, the lowest and highest
     * point (the first one wins a tie).
     */
    function summarize(points, parameter) {
        if (!points.length) return { text: 'No points.', min: null, max: null };
        let lo = points[0];
        let hi = points[0];
        points.forEach(p => {
            if (p.expectation < lo.expectation) lo = p;
            if (p.expectation > hi.expectation) hi = p;
        });
        const at = p => '⟨O⟩ = ' + formatNumber(p.expectation, true) + ' at ' + parameter + ' = ' + formatNumber(p.value);
        const text = 'Minimum ' + at(lo) + '. Maximum ' + at(hi) + '. ' + points.length + ' points from '
            + parameter + ' = ' + formatNumber(points[0].value) + ' to ' + formatNumber(points[points.length - 1].value) + '.';
        return { text, min: lo, max: hi };
    }

    /** The index of the point nearest to x (in data units). */
    function nearestIndex(points, x) {
        let best = 0;
        points.forEach((p, i) => { if (Math.abs(p.value - x) < Math.abs(points[best].value - x)) best = i; });
        return best;
    }

    /**
     * Builds the chart. `options`: { points: [{ value, expectation }], parameter,
     * width, marker }. Returns { root, setMarker(x|null), resize(width), activate(i|null) }.
     * `root` holds the SVG and the text readout; the summary is the caller's.
     */
    function create(doc, options) {
        const points = options.points.filter(p => p && isNum(p.value) && isNum(p.expectation));
        const parameter = String(options.parameter);
        const state = { width: options.width || MIN_WIDTH, marker: isNum(options.marker) ? options.marker : null, active: null };

        const svg = doc.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('class', 'sweep-svg');
        svg.setAttribute('tabindex', '0');
        svg.setAttribute('role', 'group');
        svg.setAttribute('aria-roledescription', 'line chart');
        svg.setAttribute('aria-label', 'Sweep of ' + parameter + ': use the left and right arrow keys to read each point');
        const readout = doc.createElement('div');
        readout.className = 'sweep-readout';
        readout.setAttribute('aria-live', 'polite');
        const root = doc.createElement('div');
        root.className = 'sweep-chart';
        root.appendChild(svg);
        root.appendChild(readout);

        function node(tag, attrs, text) {
            const n = doc.createElementNS(SVG_NS, tag);
            Object.keys(attrs || {}).forEach(k => n.setAttribute(k, String(attrs[k])));
            if (text !== undefined) n.textContent = text;
            return n;
        }

        function draw() {
            const L = layout(points, state.width, HEIGHT);
            const { plot } = L;
            svg.setAttribute('viewBox', '0 0 ' + L.width + ' ' + L.height);
            svg.setAttribute('width', String(L.width));
            svg.setAttribute('height', String(L.height));
            const parts = [];

            const yd = tickDecimals(L.yTicks);
            L.yTicks.forEach(t => {
                const y = L.sy(t).toFixed(1);
                parts.push(node('line', { class: 'sweep-grid', x1: plot.x0, x2: plot.x1, y1: y, y2: y }));
                parts.push(node('text', { class: 'sweep-tick', x: plot.x0 - 4, y: Number(y) + 3, 'text-anchor': 'end' }, formatTick(t, yd)));
            });
            const xd = tickDecimals(L.xTicks);
            L.xTicks.forEach(t => {
                const x = L.sx(t).toFixed(1);
                parts.push(node('line', { class: 'sweep-tick-mark', x1: x, x2: x, y1: plot.y1, y2: plot.y1 + 3 }));
                parts.push(node('text', { class: 'sweep-tick', x, y: plot.y1 + 14, 'text-anchor': 'middle' }, formatTick(t, xd)));
            });
            parts.push(node('line', { class: 'sweep-axis', x1: plot.x0, x2: plot.x1, y1: plot.y1, y2: plot.y1 }));
            parts.push(node('line', { class: 'sweep-axis', x1: plot.x0, x2: plot.x0, y1: plot.y0, y2: plot.y1 }));

            if (state.marker !== null && state.marker >= L.extent.xMin && state.marker <= L.extent.xMax) {
                const x = L.sx(state.marker).toFixed(1);
                parts.push(node('line', { class: 'sweep-marker', x1: x, x2: x, y1: plot.y0, y2: plot.y1 }));
            }

            const d = points.map((p, i) => (i ? 'L' : 'M') + L.sx(p.value).toFixed(1) + ' ' + L.sy(p.expectation).toFixed(1)).join(' ');
            parts.push(node('path', { class: 'sweep-line', d }));
            points.forEach((p, i) => {
                parts.push(node('circle', {
                    class: 'sweep-point' + (i === state.active ? ' is-active' : ''),
                    cx: L.sx(p.value).toFixed(1), cy: L.sy(p.expectation).toFixed(1), r: i === state.active ? 4 : 2,
                }));
            });

            if (state.active !== null && points[state.active]) {
                const p = points[state.active];
                const text = pointText(parameter, p);
                const boxW = Math.min(L.width - 4, text.length * 6 + 10);
                const px = L.sx(p.value);
                const bx = Math.max(2, Math.min(L.width - boxW - 2, px - boxW / 2));
                const above = L.sy(p.expectation) - 24 >= 2;
                const by = above ? L.sy(p.expectation) - 24 : L.sy(p.expectation) + 8;
                parts.push(node('rect', { class: 'sweep-tip-box', x: bx.toFixed(1), y: by.toFixed(1), width: boxW, height: 16, rx: 2 }));
                parts.push(node('text', { class: 'sweep-tip-text', x: (bx + 5).toFixed(1), y: (by + 11.5).toFixed(1) }, text));
            }
            svg.replaceChildren(...parts);
            readout.textContent = state.active !== null && points[state.active] ? pointText(parameter, points[state.active]) : '';
        }

        function activate(i) {
            state.active = i === null || !points.length ? null : Math.max(0, Math.min(points.length - 1, i));
            draw();
        }

        function indexAt(clientX) {
            const rect = svg.getBoundingClientRect ? svg.getBoundingClientRect() : { left: 0 };
            const L = layout(points, state.width, HEIGHT);
            const e = L.extent;
            const x = e.xMin + ((clientX - rect.left - L.plot.x0) / ((L.plot.x1 - L.plot.x0) || 1)) * (e.xMax - e.xMin);
            return nearestIndex(points, x);
        }

        svg.addEventListener('mousemove', ev => { if (points.length) activate(indexAt(ev.clientX)); });
        svg.addEventListener('mouseleave', () => { if (!svg.matches || !svg.matches(':focus-visible')) activate(null); });
        svg.addEventListener('focus', () => {
            if (state.active === null && points.length) activate(state.marker !== null ? nearestIndex(points, state.marker) : 0);
        });
        svg.addEventListener('blur', () => activate(null));
        svg.addEventListener('keydown', ev => {
            if (!points.length) return;
            const cur = state.active === null ? 0 : state.active;
            let next = null;
            if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') next = cur + 1;
            else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') next = cur - 1;
            else if (ev.key === 'Home') next = 0;
            else if (ev.key === 'End') next = points.length - 1;
            else if (ev.key === 'Escape') { activate(null); return; }
            if (next === null) return;
            if (ev.preventDefault) ev.preventDefault();
            activate(next);
        });

        draw();
        return {
            root,
            svg,
            activate,
            setMarker(x) { state.marker = isNum(x) ? x : null; draw(); },
            resize(width) {
                const w = Math.max(MIN_WIDTH, Math.round(width));
                if (w !== state.width) { state.width = w; draw(); }
            },
        };
    }

    const api = { HEIGHT, MIN_WIDTH, formatNumber, pointText, niceTicks, tickDecimals, formatTick, extent, layout, summarize, nearestIndex, create };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.SweepChart = api;
})(typeof window !== 'undefined' ? window : this);
