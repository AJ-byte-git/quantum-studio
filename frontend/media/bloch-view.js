/* =========================================================================
   bloch-view.js: the 3D Bloch spheres of Canvas Step mode (V2 spec §4,
   research §3.2, whose scope table is binding).

   An ES module, imported by inspector.js on the first entry to Step mode,
   together with Three.js (pinned in package.json, loaded from node_modules
   through asWebviewUri; no CDN). `THREE` is passed in.

   - ONE WebGLRenderer for every sphere: a single <canvas> laid over the
     sphere grid (inside `stage`, the grid's wrapper, so rebuilding the
     grid's cells leaves it alone); each sphere is drawn into its slot's rectangle
     (setViewport + setScissor), so there is no per-qubit WebGL context.
   - ONE shared camera: dragging any sphere orbits all of them together;
     double-click resets the view. No zoom, no pan.
   - Per sphere: wireframe sphere, X/Y/Z axes, |0⟩ |1⟩ at the poles,
     |+⟩ |−⟩ |+i⟩ |−i⟩ on the equator, and an arrow whose length is the Bloch
     vector's length (shorter for a mixed state). The qubit name, the numeric
     readout and the purity caption are DOM text (inspector.js).
   - Render on change only (new vectors, drag, resize, theme change): no
     animation loop. requestAnimationFrame is used once per change, to merge
     several changes into one frame.
   - Colours come from the CSS tokens at render time (--fg, --desc,
     --chart-primary) and are read again when the VS Code theme changes.
   - Returns null when WebGL is unavailable (the caller shows the numbers only).

   Coordinates: Bloch (x, y, z) → Three.js (y, z, x): Bloch z is up, Bloch x
   points towards the default viewer, Bloch y to the right (the usual
   textbook / Qiskit view).
   ========================================================================= */

const DEFAULT_VIEW = { azimuth: 0.55, polar: 1.18 };   // radians: from the Bloch-x side, ~22° above the equator
const CAMERA_DISTANCE = 5.0;   // with the 34° field of view, labels at LABEL_RADIUS stay inside the slot
const LABEL_RADIUS = 1.27;
const DRAG_SPEED = 0.01;
const MIN_POLAR = 0.15;
const LABEL_PX = 28;             // label texture font size (scaled down in the scene)

/** Bloch (x, y, z) → Three.js vector. */
function toScene(THREE, x, y, z) {
    return new THREE.Vector3(y, z, x);
}

/**
 * Resolves a CSS colour (any syntax, including var() and color-mix()) to
 * `{ r, g, b, a }` in 0…1 through the browser: a probe element resolves var(),
 * a 1×1 canvas resolves the colour syntax.
 */
function makeColorReader() {
    const probe = document.createElement('span');
    probe.style.display = 'none';
    document.body.appendChild(probe);
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    return function read(token) {
        probe.style.color = 'var(' + token + ')';
        const css = getComputedStyle(probe).color;
        if (!ctx) return { r: 0.5, g: 0.5, b: 0.5, a: 1, css };
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        const a = d[3] / 255;
        // getImageData is premultiplied-free (straight alpha); a fully transparent token falls back to mid grey.
        if (a === 0) return { r: 0.5, g: 0.5, b: 0.5, a: 1, css };
        return { r: d[0] / 255, g: d[1] / 255, b: d[2] / 255, a, css };
    };
}

function circlePoints(THREE, radius, segments, at) {
    const points = [];
    for (let i = 0; i <= segments; i++) {
        const t = (i / segments) * Math.PI * 2;
        points.push(at(Math.cos(t) * radius, Math.sin(t) * radius));
    }
    return new THREE.BufferGeometry().setFromPoints(points);
}

export function createBlochView(THREE, stage) {
    let renderer;
    try {
        renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
        if (!renderer.getContext()) throw new Error('no WebGL context');
    } catch (err) {
        return null;
    }
    renderer.setClearAlpha(0);
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    renderer.setScissorTest(true);
    const canvas = renderer.domElement;
    canvas.className = 'bloch-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    stage.appendChild(canvas);

    const readColor = makeColorReader();
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
    const view = { ...DEFAULT_VIEW };

    // ── Static sphere ──────────────────────────────────────────────────────
    const wireMat = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.28, depthWrite: false });
    const ringMat = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.6, depthWrite: false });
    const axisMat = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.75, depthWrite: false });
    const wire = new THREE.Group();
    // latitudes (Bloch z = const) and meridians every 30°
    [-60, -30, 30, 60].forEach(lat => {
        const r = Math.cos(lat * Math.PI / 180);
        const h = Math.sin(lat * Math.PI / 180);
        wire.add(new THREE.Line(circlePoints(THREE, r, 64, (a, b) => toScene(THREE, a, b, h)), wireMat));
    });
    for (let k = 0; k < 6; k++) {
        const t = (k * Math.PI) / 6;
        if (k === 0 || k === 3) continue;   // drawn stronger below
        wire.add(new THREE.Line(circlePoints(THREE, 1, 64, (a, b) => toScene(THREE, a * Math.cos(t), a * Math.sin(t), b)), wireMat));
    }
    // equator and the x–z / y–z great circles
    wire.add(new THREE.Line(circlePoints(THREE, 1, 96, (a, b) => toScene(THREE, a, b, 0)), ringMat));
    wire.add(new THREE.Line(circlePoints(THREE, 1, 96, (a, b) => toScene(THREE, a, 0, b)), ringMat));
    wire.add(new THREE.Line(circlePoints(THREE, 1, 96, (a, b) => toScene(THREE, 0, a, b)), ringMat));
    scene.add(wire);

    const axes = new THREE.Group();
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]].forEach(([x, y, z]) => {
        const geo = new THREE.BufferGeometry().setFromPoints([toScene(THREE, -x * 1.15, -y * 1.15, -z * 1.15), toScene(THREE, x * 1.15, y * 1.15, z * 1.15)]);
        axes.add(new THREE.Line(geo, axisMat));
    });
    scene.add(axes);

    // Pole and equator labels (sprites with canvas textures; recoloured on theme change).
    const LABELS = [
        ['|0⟩', 0, 0, 1], ['|1⟩', 0, 0, -1],
        ['|+⟩', 1, 0, 0], ['|−⟩', -1, 0, 0],
        ['|+i⟩', 0, 1, 0], ['|−i⟩', 0, -1, 0],
    ];
    const labelSprites = LABELS.map(([text, x, y, z]) => {
        const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthTest: false, depthWrite: false }));
        sprite.position.copy(toScene(THREE, x * LABEL_RADIUS, y * LABEL_RADIUS, z * LABEL_RADIUS));
        sprite.userData.text = text;
        sprite.renderOrder = 2;
        scene.add(sprite);
        return sprite;
    });

    // The state arrow (one, re-pointed for every sphere): a flat-coloured shaft and head
    // along +y, scaled to the vector's length; plus a dot for a (nearly) zero-length vector.
    const arrowMat = new THREE.MeshBasicMaterial();
    const shaftGeo = new THREE.CylinderGeometry(0.022, 0.022, 1, 12);
    shaftGeo.translate(0, 0.5, 0);
    const headGeo = new THREE.ConeGeometry(0.07, 1, 18);
    headGeo.translate(0, 0.5, 0);
    const shaft = new THREE.Mesh(shaftGeo, arrowMat);
    const head = new THREE.Mesh(headGeo, arrowMat);
    const arrow = new THREE.Group();
    arrow.add(shaft, head);
    arrow.renderOrder = 1;
    scene.add(arrow);
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 8), arrowMat);
    scene.add(dot);
    const UP = new THREE.Vector3(0, 1, 0);

    // ── Theme ──────────────────────────────────────────────────────────────
    function setColor(material, token, opacityScale) {
        const c = readColor(token);
        material.color.setRGB(c.r, c.g, c.b, THREE.SRGBColorSpace);
        if (opacityScale !== undefined) material.opacity = opacityScale * c.a;
        return c;
    }

    function labelTexture(text, css, font) {
        const c = document.createElement('canvas');
        const ctx = c.getContext('2d');
        ctx.font = LABEL_PX + 'px ' + font;
        const w = Math.ceil(ctx.measureText(text).width) + 8;
        c.width = w;
        c.height = LABEL_PX + 10;
        ctx.font = LABEL_PX + 'px ' + font;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = css;
        ctx.fillText(text, w / 2, c.height / 2);
        const tex = new THREE.CanvasTexture(c);
        tex.colorSpace = THREE.SRGBColorSpace;
        return { tex, aspect: w / c.height };
    }

    function applyTheme() {
        setColor(wireMat, '--desc', 0.28);
        setColor(ringMat, '--desc', 0.6);
        setColor(axisMat, '--desc', 0.75);
        setColor(arrowMat, '--chart-primary');
        const fg = readColor('--fg');
        const font = getComputedStyle(document.body).fontFamily || 'sans-serif';
        labelSprites.forEach(sprite => {
            const { tex, aspect } = labelTexture(sprite.userData.text, fg.css, font);
            if (sprite.material.map) sprite.material.map.dispose();
            sprite.material.map = tex;
            sprite.material.needsUpdate = true;
            sprite.scale.set(0.36 * aspect, 0.36, 1);
        });
    }
    applyTheme();

    // VS Code changes the body class and the CSS variables on <html> when the theme changes.
    const themeObserver = new MutationObserver(() => { applyTheme(); render(); });
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });

    // ── State ──────────────────────────────────────────────────────────────
    let slots = [];
    let vectors = [];
    let frame = 0;
    let lostHandler = null;

    function placeCamera() {
        const s = Math.sin(view.polar);
        camera.position.set(
            CAMERA_DISTANCE * s * Math.sin(view.azimuth),
            CAMERA_DISTANCE * Math.cos(view.polar),
            CAMERA_DISTANCE * s * Math.cos(view.azimuth),
        );
        camera.lookAt(0, 0, 0);
    }

    function pointArrow(b) {
        const len = Math.sqrt(b.x * b.x + b.y * b.y + b.z * b.z);
        if (len < 0.02) {
            arrow.visible = false;
            dot.visible = true;
            return;
        }
        arrow.visible = true;
        dot.visible = len < 0.25;
        arrow.quaternion.setFromUnitVectors(UP, toScene(THREE, b.x / len, b.y / len, b.z / len));
        const headLength = Math.min(0.22, len * 0.45);
        shaft.scale.set(1, len - headLength, 1);
        head.scale.set(Math.min(1, len * 3), headLength, Math.min(1, len * 3));
        head.position.set(0, len - headLength, 0);
    }

    function draw() {
        frame = 0;
        const rect = stage.getBoundingClientRect();
        const width = Math.round(rect.width);
        const height = Math.round(rect.height);
        if (!width || !height || !slots.length) return;   // hidden tab: drawn when shown again
        const size = renderer.getSize(new THREE.Vector2());
        if (size.x !== width || size.y !== height) renderer.setSize(width, height, true);
        placeCamera();
        renderer.setScissor(0, 0, width, height);
        renderer.clear();
        slots.forEach((slot, i) => {
            const r = slot.getBoundingClientRect();
            const w = Math.round(r.width);
            const h = Math.round(r.height);
            if (!w || !h) return;
            const left = Math.round(r.left - rect.left);
            const bottom = height - Math.round(r.top - rect.top) - h;
            renderer.setViewport(left, bottom, w, h);
            renderer.setScissor(left, bottom, w, h);
            if (camera.aspect !== w / h) {
                camera.aspect = w / h;
                camera.updateProjectionMatrix();
            }
            pointArrow(vectors[i] || { x: 0, y: 0, z: 0 });
            renderer.render(scene, camera);
        });
    }

    /** Draws once at the next frame (several calls in one frame draw once). */
    function render() {
        if (!frame) frame = requestAnimationFrame(draw);
    }

    // ── Interaction: drag orbits the shared camera, double-click resets ────
    let drag = null;
    function onDown(e) {
        if (!(e.target instanceof Element) || !e.target.closest('.bloch-slot') || e.button !== 0) return;
        drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
        stage.setPointerCapture(e.pointerId);
        stage.classList.add('is-dragging');
        e.preventDefault();
    }
    function onMove(e) {
        if (!drag || e.pointerId !== drag.id) return;
        view.azimuth -= (e.clientX - drag.x) * DRAG_SPEED;
        view.polar = Math.max(MIN_POLAR, Math.min(Math.PI - MIN_POLAR, view.polar - (e.clientY - drag.y) * DRAG_SPEED));
        drag.x = e.clientX;
        drag.y = e.clientY;
        render();
    }
    function onUp(e) {
        if (!drag || e.pointerId !== drag.id) return;
        drag = null;
        stage.classList.remove('is-dragging');
        if (stage.hasPointerCapture(e.pointerId)) stage.releasePointerCapture(e.pointerId);
    }
    function onDblClick(e) {
        if (!(e.target instanceof Element) || !e.target.closest('.bloch-slot')) return;
        view.azimuth = DEFAULT_VIEW.azimuth;
        view.polar = DEFAULT_VIEW.polar;
        render();
    }
    stage.addEventListener('pointerdown', onDown);
    stage.addEventListener('pointermove', onMove);
    stage.addEventListener('pointerup', onUp);
    stage.addEventListener('pointercancel', onUp);
    stage.addEventListener('dblclick', onDblClick);

    const resizeObserver = new ResizeObserver(() => render());
    resizeObserver.observe(stage);

    canvas.addEventListener('webglcontextlost', e => {
        e.preventDefault();
        if (lostHandler) lostHandler();
    });

    return {
        /** The elements to draw a sphere into, in order (one per qubit shown). */
        setSlots(next) {
            slots = Array.from(next || []);
            render();
        },
        /** `[{ x, y, z }]`, parallel to the slots. */
        setVectors(next) {
            vectors = Array.from(next || []);
        },
        render,
        resetView() {
            view.azimuth = DEFAULT_VIEW.azimuth;
            view.polar = DEFAULT_VIEW.polar;
            render();
        },
        onLost(fn) {
            lostHandler = fn;
        },
        dispose() {
            if (frame) cancelAnimationFrame(frame);
            themeObserver.disconnect();
            resizeObserver.disconnect();
            stage.removeEventListener('pointerdown', onDown);
            stage.removeEventListener('pointermove', onMove);
            stage.removeEventListener('pointerup', onUp);
            stage.removeEventListener('pointercancel', onUp);
            stage.removeEventListener('dblclick', onDblClick);
            renderer.dispose();
            canvas.remove();
        },
    };
}
