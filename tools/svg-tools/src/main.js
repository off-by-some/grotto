import ENGINE_WASM from './engine.cpp'; // compiled to WebAssembly by build.mjs
import { colorOf, group, inside, readDoc, recolor, remove, rename, sameColor, ungroup, withGroups, writeSvg } from './edit.js';
import { MAX_COLORS, MIN_COLORS, fromHex, missingColor, readHex, sampleColors, suggestPalettes, toHex } from './palette.js';

/* ================================================================ helpers */
const $ = id => document.getElementById(id);
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const makeCanvas = (w, h) => Object.assign(document.createElement('canvas'), {width: w, height: h});
const bytesText = n => n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(1)} MB`;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const touchDevice = matchMedia('(pointer: coarse)').matches;

/* =============================================================== settings */
const QUALITY = {
  quick: {label: 'Quick', pixels: 1e6, note: 'A fast look, with the least memory.'},
  balanced: {label: 'Balanced', pixels: 4e6, note: 'Right for most pictures.'},
  best: {label: 'Best', pixels: 8e6, note: 'Finest edges. Slow, and best on a computer.'},
};
const FORMAT = {
  svg: {label: 'SVG', mime: 'image/svg+xml', note: 'Sharp at any size, and editable.'},
  png: {label: 'PNG', mime: 'image/png', note: 'Exact pixels. Keeps transparency.'},
  jpg: {label: 'JPG', mime: 'image/jpeg', note: 'Small and opens anywhere. White background.'},
  webp: {label: 'WebP', mime: 'image/webp', note: 'Smaller than PNG. Keeps transparency.'},
};
const PRESET = {1: {label: 'Original'}, 2: {label: '2×'}, '4k': {label: '4K'}, own: {label: 'Custom'}};
const MODE = {
  unlimited: {label: '<span class="chip all"></span>Unlimited', note: 'Every shade in the picture, with soft gradients.'},
  custom: {label: '<span class="chip few"></span>Custom', note: 'Only the colors you choose, each one flat.'},
};
const STORE = 'p2v';
const settings = {detail: 0, qual: 'balanced', fmt: 'svg', preset: '1', mode: 'unlimited', count: 6, reach: 8};
try {
  const saved = JSON.parse(localStorage.getItem(STORE)) || {};
  if (Number.isFinite(saved.detail)) settings.detail = clamp(Math.round(saved.detail), -10, 10);
  if (saved.qual in QUALITY) settings.qual = saved.qual;
  if (saved.fmt in FORMAT) settings.fmt = saved.fmt;
  if (saved.mode in MODE) settings.mode = saved.mode;
  if (Number.isFinite(saved.count)) settings.count = saved.count;
  if (Number.isFinite(saved.reach)) settings.reach = clamp(Math.round(saved.reach), 0, 40);
  if (saved.preset in PRESET && saved.preset !== 'own') settings.preset = saved.preset;
} catch { /* private mode: defaults are fine */ }
function remember() { try { localStorage.setItem(STORE, JSON.stringify(settings)); } catch { /* same */ } }

function segmented(id, options, onChange) {
  $(id).innerHTML = Object.entries(options).map(([value, o]) =>
    `<label><input type="radio" name="${id}" id="${id}-${value}" value="${value}"${settings[id] === value ? ' checked' : ''}>${o.label}</label>`).join('');
  $(id).addEventListener('change', e => { settings[id] = e.target.value; remember(); onChange(); });
}

/* ================================================================== state */
let picture = null;   // {canvas, w, h, name, opaque, sample, colors, labels, free}; w and h are the true size
let vector = null;    // {svg, vw, vh, line, items, bitmap, opaque, limited, facts}
let worker = null, core = null;

function say(text = '', bad = true) {
  $('msg').hidden = !text; $('msg').textContent = text; $('msg').classList.toggle('bad', bad);
}

/* ============================================================= conversion */
// Runs inside a worker, so the page stays responsive while it computes.
async function work({data: {module, pixels, w, h, detail, max, palette, labels}}) {
  try {
    const imports = {};
    for (const i of WebAssembly.Module.imports(module)) (imports[i.module] ??= {})[i.name] = () => 0;
    imports.env.progress = (stage, part) => postMessage({stage, part});
    const x = (await WebAssembly.instantiate(module, imports)).exports;
    x._initialize?.();
    const put = (at, bytes) => new Uint8Array(x.memory.buffer).set(bytes, at >>> 0);
    put(x.input_ptr(pixels.length), pixels);
    if (palette) put(x.palette_ptr(palette.length / 4), palette);
    if (labels) put(x.labels_ptr(labels.length / 4), labels);
    const shapes = x.run(w, h, detail, max);
    const svg = new Uint8Array(x.memory.buffer, x.svg_ptr() >>> 0, x.svg_len()).slice();
    // the shapes found, before any palette: a later run on the same picture starts from them
    const found = labels ? null : new Uint8Array(x.memory.buffer, x.labels() >>> 0, x.labels_len() * 4).slice();
    postMessage({shapes, svg, found}, found ? [svg.buffer, found.buffer] : [svg.buffer]);
  } catch (error) { postMessage({error: String(error?.message || error)}); }
}
const workerUrl = URL.createObjectURL(new Blob([`onmessage = ${work}`], {type: 'text/javascript'}));
const STAGES = [['Preparing', 0, .02], ['Finding shapes', .02, .52], ['Fitting outlines', .52, .92], ['Drawing curves', .92, 1], ['Matching colors', .5, .52]];

function progress(text, part) {
  if ($('step').textContent !== text) $('step').textContent = text;
  $('fill').style.transform = `scaleX(${part})`;
  $('track').setAttribute('aria-valuenow', Math.round(part * 100));
}
function endWork() {
  worker?.terminate(); worker = null;
  $('busy').hidden = true; $('stage').classList.remove('busy');
}
function pauseWork(text) {                 // cancelled or failed: offer another go
  endWork();
  $('busy').hidden = false; $('busy').classList.add('stopped'); $('step').textContent = text; $('cancel').textContent = 'Convert';
  refreshActions();
}
async function convert() {
  clearTimeout(waiting); waiting = 0;
  if (!picture) return;
  endWork(); say();
  const job = picture, started = performance.now(), key = `${settings.detail} ${settings.qual}`;
  const colors = settings.mode === 'custom' ? palette.map(c => ({...c})) : null;
  if (!colors && job.free?.key === key) { showResult(job.free.vector); return; }
  $('busy').hidden = false; $('busy').classList.remove('stopped'); $('stage').classList.add('busy'); $('cancel').textContent = 'Cancel';
  progress('Preparing', 0);
  try { core ??= await WebAssembly.compile(ENGINE_WASM); }
  catch { pauseWork('Not converted'); say('This browser cannot run the converter. Try a current Chrome, Edge, Firefox or Safari.'); return; }
  if (job !== picture) return;
  endWork(); $('busy').hidden = false; $('stage').classList.add('busy');

  const {width, height} = job.canvas, pixels = job.canvas.getContext('2d').getImageData(0, 0, width, height).data;
  const me = worker = new Worker(workerUrl);
  refreshActions();
  const fail = () => {
    if (worker !== me) return;
    pauseWork('Not converted');
    say(settings.qual === 'quick' ? 'This device ran out of memory. Try a smaller picture.' : 'This device ran out of memory. Choose Quick and try again.');
  };
  me.onerror = fail;
  me.onmessage = ({data}) => {
    if (worker !== me) return;
    if (data.error) { console.error(data.error); fail(); return; }
    if (!data.svg) { const [text, a, b] = STAGES[data.stage]; progress(text, a + (b - a) * data.part); return; }
    endWork();
    if (data.found) job.labels = {key, data: data.found};
    vector = readSvg(new TextDecoder().decode(data.svg));
    vector.limited = !!colors; vector.opaque = job.opaque && (!colors || colors.every(c => c.a === 255));
    vector.bitmap = makeBitmap();
    vector.facts = {fShapes: data.shapes.toLocaleString(), fBytes: bytesText(data.svg.length), fSecs: `${((performance.now() - started) / 1e3).toFixed(1)} s`};
    if (!colors) job.free = {key, vector};
    showResult(vector);
  };
  me.postMessage({
    module: core, pixels, w: width, h: height, detail: 2 ** (settings.detail / 10), max: QUALITY[settings.qual].pixels,
    palette: colors && Uint8Array.from(colors.flatMap(c => [...fromHex(c.hex), c.a])),
    labels: job.labels?.key === key ? job.labels.data : null,
  }, [pixels.buffer]);
}
let waiting = 0;                           // a change is about to start a conversion
function convertSoon(ms = 400) { clearTimeout(waiting); waiting = setTimeout(convert, ms); refreshActions(); }
function showResult(result) {
  vector = result;
  for (const id in vector.facts) $(id).textContent = vector.facts[id];
  refreshActions(); viewChanged();
}

/* ================================================================ drawing */
// The SVG text is the single source of truth: every canvas is drawn from it.
function readSvg(svg) {
  const [, vw, vh] = svg.match(/viewBox="0 0 (\d+) (\d+)"/), line = +svg.match(/stroke-width="([\d.]+)"/)[1];
  const items = [], gradients = {};
  for (const row of svg.split('\n')) {
    const p = row.match(/^<path (fill|stroke)="([^"]+)" d="([^"]*)"(?: fill-opacity="([^"]+)")?/);
    if (p) { items.push({fill: p[1] === 'fill', paint: p[2].startsWith('url') ? gradients[p[2].slice(5, -1)] : p[2], path: new Path2D(p[3]), alpha: +(p[4] ?? 1)}); continue; }
    const g = row.match(/id="(g\d+)" x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)".*?stop-color="([^"]+)".*?stop-color="([^"]+)"/);
    if (g) { const q = view.createLinearGradient(+g[2], +g[3], +g[4], +g[5]); q.addColorStop(0, g[6]); q.addColorStop(1, g[7]); gradients[g[1]] = q; }
  }
  return {svg, vw: +vw, vh: +vh, line, items, bitmap: null};
}
function paintVector(ctx, w, h, x = 0, y = 0) {
  ctx.setTransform(w / vector.vw, 0, 0, h / vector.vh, x, y);
  ctx.lineWidth = vector.line;
  for (const {fill, paint, path, alpha} of vector.items) {
    ctx.globalAlpha = alpha;
    if (fill) { ctx.fillStyle = paint; ctx.fill(path); } else { ctx.strokeStyle = paint; ctx.stroke(path); }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
  if (!vector.opaque) return;             // close the faint see-through seams between shapes
  ctx.globalCompositeOperation = 'destination-over';
  for (let i = 0; i < 3; i++) ctx.drawImage(ctx.canvas, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
}
function render(w, h, background) {
  const canvas = makeCanvas(w, h), ctx = canvas.getContext('2d');
  if (!ctx) return null;
  paintVector(ctx, w, h);
  if (background) { ctx.globalCompositeOperation = 'destination-over'; ctx.fillStyle = background; ctx.fillRect(0, 0, w, h); }
  return canvas;
}

function makeBitmap() {                    // what the viewer shows until you zoom in closer
  const k = Math.min(2, (touchDevice ? 2048 : 3000) / Math.max(picture.w, picture.h));
  return render(Math.max(1, Math.round(picture.w * k)), Math.max(1, Math.round(picture.h * k)));
}

/* ================================================================= viewer */
const stage = $('stage'), bar = $('bar'), view = $('view').getContext('2d');
const PAD = 24, MAX_ZOOM = 32;
const cam = {s: 1, x: 0, y: 0};            // CSS pixels per picture pixel, and the picture's top left
let stageW = 0, stageH = 0, dpr = 1, fitScale = 1, split = .5, barAt = 0;
let sharp = null, sharpTimer = 0, frame = 0, glide = 0, checker = null;

const isFit = () => cam.s <= fitScale * 1.001;
function settleCam() {                     // small pictures stay centred; large ones keep their edges in reach
  for (const [axis, room, size] of [['x', stageW, picture.w * cam.s], ['y', stageH, picture.h * cam.s]])
    cam[axis] = size <= room ? (room - size) / 2 : clamp(cam[axis], room - size - PAD, PAD);
}
function zoomAt(scale, cx = stageW / 2, cy = stageH / 2) {
  const s = clamp(scale, fitScale, Math.max(MAX_ZOOM, fitScale * 4)), k = s / cam.s;
  cam.x = cx - (cx - cam.x) * k; cam.y = cy - (cy - cam.y) * k; cam.s = s;
  viewChanged();
}
function glideTo(scale, cx, cy) {          // buttons, keys and double taps ease; gestures track the hand
  cancelAnimationFrame(glide);
  const from = cam.s, to = clamp(scale, fitScale, Math.max(MAX_ZOOM, fitScale * 4)), t0 = performance.now();
  if (calm.matches) { zoomAt(to, cx, cy); return; }
  const tick = now => {
    const t = clamp((now - t0) / 220, 0, 1), e = 1 - (1 - t) ** 3;
    zoomAt(from * (to / from) ** e, cx, cy);
    if (t < 1) glide = requestAnimationFrame(tick);
  };
  glide = requestAnimationFrame(tick);
}
function viewChanged() {
  if (!picture) return;
  settleCam(); sharp = null; redraw(); clearTimeout(sharpTimer);
  stage.classList.toggle('zoomed', !isFit());
  $('pct').textContent = `${Math.round(cam.s * 100)}%`;
  $('zoomOut').disabled = $('zoomFit').disabled = isFit();
  if (vector?.bitmap && picture.w * cam.s * dpr > vector.bitmap.width * 1.02) sharpTimer = setTimeout(sharpen, 200);
}
function sharpen() {                       // at rest, redraw the real curves for exactly this view
  if (!vector?.bitmap || pointers.size) return;
  const canvas = makeCanvas($('view').width, $('view').height), ctx = canvas.getContext('2d'), box = pictureBox();
  ctx.beginPath(); ctx.rect(...box); ctx.clip();
  paintVector(ctx, box[2], box[3], box[0], box[1]);
  sharp = canvas; redraw();
}
const pictureBox = () => [cam.x * dpr, cam.y * dpr, picture.w * cam.s * dpr, picture.h * cam.s * dpr];
function redraw() { frame ||= requestAnimationFrame(() => { frame = 0; draw(); }); }
function draw() {
  const {width, height} = $('view');
  view.setTransform(1, 0, 0, 1, 0, 0); view.clearRect(0, 0, width, height);
  if (!picture) return;
  const box = pictureBox(), ready = !!vector?.bitmap && !picking;
  const left = Math.max(0, cam.x), right = Math.min(stageW, cam.x + picture.w * cam.s);
  const top = Math.max(0, cam.y), bottom = Math.min(stageH, cam.y + picture.h * cam.s);
  barAt = !ready ? right : editing ? left : clamp(split * stageW, left, right);
  const side = (a, b, opaque, paint) => {
    if (b <= a) return;
    view.save(); view.beginPath(); view.rect(a * dpr, 0, (b - a) * dpr, height); view.clip();
    if (!opaque) { view.fillStyle = checker ??= makeChecker(); view.fillRect(...box); }
    paint(); view.restore();
  };
  side(left, barAt, picture.opaque, () => { view.imageSmoothingEnabled = cam.s * dpr < 4; view.imageSmoothingQuality = 'high'; view.drawImage(picture.canvas, ...box); });
  if (ready) side(barAt, right, vector.opaque, () => { view.imageSmoothingQuality = 'high'; sharp ? view.drawImage(sharp, 0, 0) : view.drawImage(vector.bitmap, ...box); });

  if (ready && editing) drawPicked(box);
  bar.hidden = $('tagA').hidden = $('tagB').hidden = !ready || editing;
  if (!ready || editing) return;
  bar.style.cssText = `transform:translateX(${barAt}px);top:${top}px;height:${bottom - top}px`;
  const part = Math.round((barAt - left) / Math.max(1, right - left) * 100);
  bar.setAttribute('aria-valuenow', part); bar.setAttribute('aria-valuetext', `${part}% original`);
  $('tagA').style.transform = `translate(${left + 12}px,${top + 12}px)`; $('tagA').classList.toggle('off', barAt - left < 112);
  $('tagB').style.transform = `translate(${right - 12}px,${top + 12}px) translateX(-100%)`; $('tagB').classList.toggle('off', right - barAt < 112);
}
function makeChecker() {
  const tile = makeCanvas(16, 16), t = tile.getContext('2d');
  t.fillStyle = '#fff'; t.fillRect(0, 0, 16, 16); t.fillStyle = '#dddbd6'; t.fillRect(0, 0, 8, 8); t.fillRect(8, 8, 8, 8);
  return view.createPattern(tile, 'repeat');
}
function measure() {
  const wasFit = !stageW || isFit(), midX = (stageW / 2 - cam.x) / cam.s, midY = (stageH / 2 - cam.y) / cam.s;
  stageW = stage.clientWidth; stageH = stage.clientHeight; dpr = Math.min(devicePixelRatio || 1, 3);
  const w = Math.round(stageW * dpr), h = Math.round(stageH * dpr);
  if ($('view').width !== w || $('view').height !== h) { $('view').width = w; $('view').height = h; }
  if (!picture || !stageW) return;
  const pad = Math.min(PAD, stageW * .04);
  fitScale = Math.min((stageW - pad * 2) / picture.w, (stageH - pad * 2) / picture.h);
  if (wasFit) cam.s = fitScale; else { cam.s = Math.max(cam.s, fitScale); cam.x = stageW / 2 - midX * cam.s; cam.y = stageH / 2 - midY * cam.s; }
  if (frame) { cancelAnimationFrame(frame); frame = 0; }
  viewChanged(); draw();                   // same frame, so resizing never flashes
}
new ResizeObserver(measure).observe(stage);

/* --------------------------------------------------------------- pointers */
const pointers = new Map();                // id -> {x, y}
let mode = '', grab = 0, travelled = 0, lastTap = {t: 0, x: 0, y: 0};
const place = e => { const r = stage.getBoundingClientRect(); return {x: e.clientX - r.left, y: e.clientY - r.top}; };

stage.addEventListener('pointerdown', e => {
  if (!picture || (e.button && !(editing && e.button === 1)) || e.target.closest('button, #busy')) return;
  const p = place(e), onBar = !!e.target.closest('#bar');
  if (picking) {
    e.preventDefault(); if (pointers.size) return;
    pointers.set(e.pointerId, p); stage.setPointerCapture(e.pointerId); mode = 'sample'; aimAt(p, e.pointerType); return;
  }
  if (e.pointerType === 'mouse' || onBar) e.preventDefault();      // no text or picture selection
  cancelAnimationFrame(glide); getSelection()?.removeAllRanges();
  pointers.set(e.pointerId, p); stage.setPointerCapture(e.pointerId);
  if (pointers.size > 1) { mode = 'pinch'; travelled = 99; document.body.classList.remove('sliding'); return; }
  travelled = 0; mode = onBar ? 'slide' : 'pan';
  if (editing && e.pointerType !== 'touch' && !e.button && !handed()) { mode = 'pick'; pickFrom = p; stage.focus({preventScroll: true, focusVisible: false}); return; }
  if (onBar) { grab = p.x - barAt; document.body.classList.add('sliding'); bar.focus({preventScroll: true, focusVisible: false}); }
  else { stage.focus({preventScroll: true, focusVisible: false}); if (!isFit()) stage.classList.add('moving'); }
});
stage.addEventListener('pointermove', e => {
  if (picking) { if (e.pointerType === 'mouse' || pointers.has(e.pointerId)) aimAt(place(e), e.pointerType); return; }
  const was = pointers.get(e.pointerId); if (!was) { if (editing && e.pointerType === 'mouse') hover(place(e)); return; }
  const p = place(e); pointers.set(e.pointerId, p); travelled += Math.hypot(p.x - was.x, p.y - was.y);
  if (mode === 'pick') { if (travelled > 4) { marquee = [pickFrom, p]; redraw(); } }
  else if (mode === 'slide') { split = clamp((p.x - grab) / stageW, 0, 1); redraw(); }
  else if (mode === 'pinch' && pointers.size === 2) {
    const other = [...pointers].find(([id]) => id !== e.pointerId)[1], gap = q => Math.hypot(q.x - other.x, q.y - other.y) || 1;
    cam.x += (p.x - was.x) / 2; cam.y += (p.y - was.y) / 2;
    zoomAt(cam.s * gap(p) / gap(was), (p.x + other.x) / 2, (p.y + other.y) / 2);
  } else if (mode === 'pan' && !isFit()) { cam.x += p.x - was.x; cam.y += p.y - was.y; viewChanged(); }
});
function release(e) {
  if (!pointers.delete(e.pointerId)) return;
  if (mode === 'sample') { mode = ''; if (e.type === 'pointerup') takeAim(); else $('loupe').hidden = true; return; }
  if (pointers.size) { mode = 'pan'; return; }
  document.body.classList.remove('sliding'); stage.classList.remove('moving');
  if (editing && !handed() && e.type === 'pointerup' && (mode === 'pick' || (mode === 'pan' && travelled < 8 && !e.button))) { pickAt(e, place(e)); mode = ''; return; }
  marquee = null;
  if (e.type === 'pointerup' && mode === 'pan' && travelled < 8) {
    const p = place(e), again = e.timeStamp - lastTap.t < 320 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 28;
    lastTap = again ? {t: 0, x: 0, y: 0} : {t: e.timeStamp, ...p};
    if (again) glideTo(isFit() ? Math.max(1, fitScale * 3) : fitScale, p.x, p.y);
  }
  if (mode !== 'slide' || !sharp) viewChanged();
  mode = '';
}
stage.addEventListener('pointerup', release);
stage.addEventListener('pointercancel', release);
stage.addEventListener('pointerleave', () => { if (!pointers.size) { $('loupe').hidden = true; hover(null); } });
for (const type of ['dragstart', 'selectstart']) stage.addEventListener(type, e => e.preventDefault());
stage.addEventListener('contextmenu', e => { if (touchDevice) e.preventDefault(); });

/* ---------------------------------------------- wheel, trackpad and pinch */
// Trackpad: two fingers move, pinch zooms.  Mouse: the wheel zooms.
// A gesture keeps the kind it started with, so momentum never flips mid-way.
let wheelEnd = 0, wheelIsMouse = false;
stage.addEventListener('wheel', e => {
  if (!picture) return;
  e.preventDefault(); cancelAnimationFrame(glide);
  if (e.timeStamp - wheelEnd > 180) wheelIsMouse = e.deltaMode !== 0 || (!e.deltaX && Math.abs(e.deltaY) >= 50 && Math.abs(e.wheelDeltaY || 0) % 120 === 0);
  wheelEnd = e.timeStamp;
  const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? stageH : 1, dx = e.deltaX * unit, dy = e.deltaY * unit, p = place(e);
  if (e.ctrlKey || e.metaKey) zoomAt(cam.s * Math.exp(-clamp(dy, -60, 60) * (wheelIsMouse ? .004 : .01)), p.x, p.y);
  else if (wheelIsMouse && !e.shiftKey) zoomAt(cam.s * Math.exp(-clamp(dy, -120, 120) * .0025), p.x, p.y);
  else if (!isFit()) { cam.x -= e.shiftKey && !dx ? dy : dx; cam.y -= e.shiftKey && !dx ? 0 : dy; viewChanged(); }
}, {passive: false});
let gestureScale = 1;                      // Safari on the Mac reports trackpad pinches this way
stage.addEventListener('gesturestart', e => { e.preventDefault(); gestureScale = cam.s; });
stage.addEventListener('gesturechange', e => { e.preventDefault(); if (picture && !pointers.size) { const p = place(e); zoomAt(gestureScale * e.scale, p.x, p.y); } });
stage.addEventListener('gestureend', e => e.preventDefault());

/* --------------------------------------------------------------- keyboard */
bar.addEventListener('keydown', e => {
  const step = e.shiftKey ? .1 : .02, to = {ArrowLeft: split - step, ArrowDown: split - step, ArrowRight: split + step, ArrowUp: split + step, Home: 0, End: 1}[e.key];
  if (to === undefined) return;
  e.preventDefault(); e.stopPropagation(); split = clamp(to, cam.x / stageW, (cam.x + picture.w * cam.s) / stageW); split = clamp(split, 0, 1); redraw();
});
stage.addEventListener('keydown', e => {
  if (e.target !== stage || isFit()) return;
  const d = {ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60]}[e.key];
  if (d) { e.preventDefault(); cam.x += d[0]; cam.y += d[1]; viewChanged(); }
});
const zoomBy = f => picture && glideTo(cam.s * f), zoomFit = () => picture && glideTo(fitScale), zoomFull = () => picture && glideTo(1);
addEventListener('keydown', e => {
  if (e.key === 'Escape' && picking) { stopPicking(); $('dropper').focus(); return; }
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.target.closest?.('input')) return;
  const act = {'+': () => zoomBy(1.5), '=': () => zoomBy(1.5), '-': () => zoomBy(1 / 1.5), 0: zoomFit, 1: zoomFull}[e.key];
  if (act) { e.preventDefault(); act(); }
});
$('zoomIn').onclick = () => zoomBy(1.5); $('zoomOut').onclick = () => zoomBy(1 / 1.5);
$('zoomFit').onclick = zoomFit; $('pct').onclick = zoomFull;

/* ================================================================ loading */
let loads = 0;
async function openFile(blob, name) {
  const mine = ++loads; say();
  let image;
  try { image = await createImageBitmap(blob); }
  catch {
    const url = URL.createObjectURL(blob);
    try { image = new Image(); image.src = url; await image.decode(); }
    catch { if (mine === loads) say('That file is not a picture this browser can open. Try PNG, JPG, WebP or GIF.'); URL.revokeObjectURL(url); return; }
  }
  if (mine !== loads || (unsaved() && !(await mayLose('Replace your edited picture?', 'Replace'))) || mine !== loads) return;
  const w = image.naturalWidth || image.width, h = image.naturalHeight || image.height;
  if (!w || !h) { say('That picture has no size of its own. Save it as a PNG first.'); return; }
  const k = Math.min(1, Math.sqrt(QUALITY.best.pixels / (w * h)));
  const canvas = makeCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))), ctx = canvas.getContext('2d', {willReadFrequently: true});
  ctx.imageSmoothingQuality = 'high'; ctx.drawImage(image, 0, 0, canvas.width, canvas.height); image.close?.();
  show({canvas, w, h, name, sample: false});
}
function show(next) {
  const px = next.canvas.getContext('2d').getImageData(0, 0, next.canvas.width, next.canvas.height).data;
  next.opaque = true; for (let i = 3; i < px.length; i += 4) if (px[i] < 255) { next.opaque = false; break; }
  next.colors = sampleColors({data: px, width: next.canvas.width, height: next.canvas.height}); next.palettes = suggestPalettes(next.colors);
  const byHand = !!picture?.palettes.length && !picture.palettes.some(p => sameColors(palette, p));
  stopPicking(); dropEdits(); picture = next; vector = null; split = .5; stageW = 0;
  $('name').textContent = $('name').title = next.name; $('dim').textContent = `${next.w.toLocaleString()} × ${next.h.toLocaleString()}`;
  for (const id of ['fShapes', 'fBytes', 'fSecs']) $(id).textContent = '–';
  const t = $('thumb').getContext('2d'), side = Math.min(next.canvas.width, next.canvas.height); t.clearRect(0, 0, 168, 168); t.imageSmoothingQuality = 'high';
  t.drawImage(next.canvas, (next.canvas.width - side) / 2, (next.canvas.height - side) / 2, side, side, 0, 0, 168, 168);
  $('pick').textContent = next.sample ? 'Choose a picture' : 'Choose another';
  $('pick').classList.toggle('main', next.sample); $('save').classList.toggle('main', !next.sample);
  if (settings.preset === 'own') { settings.preset = '1'; $('preset-1').checked = true; }
  steps = byHand ? [palette] : [];         // a palette made by hand is one Undo away on the next picture
  suggestFor(settings.count); showPalette();
  fillSize(); measure(); convert();
}
$('file').addEventListener('change', e => { const [f] = e.target.files; if (f) openFile(f, f.name); e.target.value = ''; });
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
addEventListener('dragenter', e => { if (hasFiles(e)) $('cover').hidden = false; });
addEventListener('dragover', e => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('cover').hidden = true; });
addEventListener('drop', e => {
  if (!hasFiles(e)) return;
  e.preventDefault(); $('cover').hidden = true;
  const f = [...e.dataTransfer.files].find(f => f.type.startsWith('image/'));
  f ? openFile(f, f.name) : say('That was not a picture file.');
});
addEventListener('paste', e => { const f = [...(e.clipboardData?.files || [])].find(f => f.type.startsWith('image/')); if (f) { e.preventDefault(); openFile(f, 'Pasted picture'); } });

/* ================================================================= saving */
let downloads = null, downloadsKnown = !window.claude?.use;
if (!downloadsKnown) claude.use('downloads').then(d => { downloads = d; }, () => {}).finally(() => { downloadsKnown = true; });
const size = () => [Math.round(+$('w').value) || 0, Math.round(+$('h').value) || 0];
function fillSize() {
  if (!picture || settings.preset === 'own') return;
  const k = settings.preset === '4k' ? 3840 / Math.max(picture.w, picture.h) : +settings.preset;
  $('w').value = Math.max(1, Math.round(picture.w * k)); $('h').value = Math.max(1, Math.round(picture.h * k));
}
function refreshActions() {
  const [w, h] = size(), ready = !!vector && !worker && !waiting && !mixing, {label, note} = FORMAT[settings.fmt];
  $('save').disabled = !(ready && w > 0 && h > 0); $('save').textContent = `Save ${label}`;
  $('edit').disabled = !ready; $('edit').textContent = edited() ? 'Continue editing' : 'Edit shapes';
  $('copy').hidden = settings.fmt !== 'svg'; $('copy').disabled = !ready;
  $('fmtNote').textContent = note; $('qualNote').textContent = QUALITY[settings.qual].note; $('modeNote').textContent = MODE[settings.mode].note;
}
for (const [id, other] of [['w', 'h'], ['h', 'w']]) {
  $(id).addEventListener('input', () => {
    settings.preset = 'own'; $('preset-own').checked = true;
    const v = +$(id).value; if (v > 0 && picture) $(other).value = Math.max(1, Math.round(v * picture[other] / picture[id]));
    refreshActions();
  });
  $(id).addEventListener('focus', e => e.target.select());
  $(id).addEventListener('blur', () => { if (!(+$(id).value > 0)) { settings.preset = '1'; $('preset-1').checked = true; fillSize(); refreshActions(); } });
  $(id).addEventListener('keydown', e => { if (e.key === 'Enter') $('save').click(); });
}
const svgAt = (w, h) => vector.svg.replace(/ width="\d+" height="\d+"/, ` width="${w}" height="${h}"`);
async function makeFile(w, h) {            // -> Blob, or a sentence saying why not
  const {mime} = FORMAT[settings.fmt];
  if (settings.fmt === 'svg') return new Blob([svgAt(w, h)], {type: mime});
  if (w > 16384 || h > 16384 || w * h > (touchDevice ? 16.7e6 : 120e6)) return touchDevice ? 'That is too large for this device to draw. Stay under 4096 × 4096, or save an SVG.' : 'That is too large to draw. Choose a smaller size, or save an SVG.';
  await new Promise(r => setTimeout(r, 30));     // let the button repaint first
  const canvas = render(w, h, settings.fmt === 'jpg' ? '#fff' : ''), blob = canvas && await new Promise(r => canvas.toBlob(r, mime, .93));
  if (canvas) canvas.width = canvas.height = 1;  // Safari holds canvas memory otherwise
  if (!blob) return 'This device could not draw a picture that large. Choose a smaller size, or save an SVG.';
  return blob.type === mime ? blob : 'This browser cannot write WebP files. Choose PNG or JPG.';
}
const SAVE_ERRORS = {
  rate_limited: 'A save is already waiting. Finish that one first.',
  too_large: 'That file is too large to save here. Choose a smaller size.',
  host_unavailable: 'This app cannot save files. Open the page in a browser instead.',
};
$('save').onclick = async () => {
  if ($('save').disabled) return;
  const [w, h] = size(), ext = settings.fmt; say();
  $('save').disabled = true; $('save').textContent = 'Preparing…';
  try {
    const data = await makeFile(w, h);
    if (typeof data === 'string') { say(data); return; }
    const stem = picture.name.replace(/\.[^.]*$/, '').replace(/[^\p{L}\p{N}._ -]+/gu, '-').trim() || 'picture', filename = `${stem}-vector.${ext}`;
    if (downloads) await downloads.save({filename, data});
    else if (window.claude?.use) { say(downloadsKnown ? 'Saving is not available in this view. Open the page in a browser, or copy the SVG code.' : 'Saving is still getting ready. Try again in a moment.'); return; }
    else { const a = Object.assign(document.createElement('a'), {href: URL.createObjectURL(data), download: filename}); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 6e4); }
    if (edit) edit.saved = edit.state;
    say(`Saved ${FORMAT[ext].label}, ${w} × ${h}, ${bytesText(data.size)}.`, false);
  } catch (e) {
    if (e?.code !== 'declined') say(SAVE_ERRORS[e?.code] || 'The file could not be saved. Try again, or copy the SVG code.');
  } finally { refreshActions(); }
};
$('copy').onclick = async () => {
  const [w, h] = size();
  try { await navigator.clipboard.writeText(svgAt(w || picture.w, h || picture.h)); $('copy').textContent = 'Copied'; setTimeout(() => { $('copy').textContent = 'Copy code'; }, 1600); }
  catch { say('The browser blocked copying. Save the SVG instead.'); }
};

/* ================================================================ palette */
let palette = [];                          // [{hex, a}], a from 0 to 255
let chosen = -1;                           // the color being edited
let steps = [], mixing = false;            // undo history; mixing: a drag in a picker is one step
let picking = false, aimed = null;
const HISTORY = 50;

const keepStep = () => { steps.push(palette.map(c => ({...c}))); if (steps.length > HISTORY) steps.shift(); };
const sameColors = (p, q) => p.length === q.length && p.every((c, i) => c.hex === q[i] && c.a === 255);
function suggestFor(count) {               // the suggestion closest to that many colors
  const lone = missingColor(picture.colors, ['#ffffff']), pair = [lone, lone === '#ffffff' ? '#000000' : '#ffffff'];   // a one-color picture has none
  const pick = picture.palettes.reduce((p, q) => Math.abs(q.length - count) < Math.abs(p.length - count) ? q : p, picture.palettes[0] || pair);
  palette = pick.map(hex => ({hex, a: 255})); chosen = -1;
}
function changed() { showPalette(); convertSoon(); }

const ICON_X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
function showPalette() {
  const custom = settings.mode === 'custom';
  $('suggested').hidden = !custom || !picture.palettes.length; $('palette').hidden = !custom; $('undo').hidden = !steps.length;
  $('rows').innerHTML = picture.palettes.map((p, i) =>
    `<label><input type="radio" name="rows" value="${i}" aria-label="${p.length} colors"${sameColors(palette, p) ? ' checked' : ''}><span aria-hidden="true">${p.length}</span><span class="strip">${p.map(hex => `<i style="background:${hex}"></i>`).join('')}</span></label>`).join('');
  $('swatches').innerHTML = palette.map(({hex, a}, i) =>
    `<li><button class="swatch" type="button" data-i="${i}" aria-pressed="${i === chosen}" aria-label="Color ${i + 1}, ${hex}" title="${hex}" style="--c:${hex};--a:${a / 255}"></button>${
      i === chosen && palette.length > MIN_COLORS ? `<button class="remove" type="button" aria-label="Remove ${hex}">${ICON_X}</button>` : ''}</li>`).join('')
    + (palette.length < MAX_COLORS ? '<li><button id="add" type="button" aria-label="Add a color" title="Add a color"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M12 5v14"/></svg></button></li>' : '');
  $('editor').hidden = chosen < 0; $('swatchNote').hidden = chosen >= 0;
  if (chosen >= 0) showEditor();
}
function showEditor() {                    // cheap enough to follow a drag
  const {hex, a} = palette[chosen], part = Math.round(a / 2.55), swatch = $('swatches').children[chosen].firstChild;
  swatch.style.cssText = `--c:${hex};--a:${a / 255}`; swatch.title = hex; swatch.ariaLabel = `Color ${chosen + 1}, ${hex}`;
  $('well').style.setProperty('--c', hex); $('color').value = hex;
  if (document.activeElement !== $('hex')) $('hex').value = hex;
  $('hex').removeAttribute('aria-invalid');
  $('opacity').value = part; $('opacity').style.setProperty('--p', `${part}%`); $('opacityText').textContent = part ? `${part}%` : '0%, cut out';
}
const swatchButton = i => $('swatches').querySelector(`[data-i="${i}"]`);
function choose(i) { stopPicking(); chosen = i; lastMix = {}; showPalette(); swatchButton(i)?.focus({preventScroll: true}); }
function removeColor() {
  if (chosen < 0 || palette.length <= MIN_COLORS) return;
  keepStep(); palette.splice(chosen, 1); chosen = Math.min(chosen, palette.length - 1); stopPicking(); changed(); swatchButton(chosen)?.focus();
}

// Recolour what is on screen at once; the engine then re-decides which shapes suit the new color.
let previewFrame = 0;
const written = hex => hex[1] === hex[2] && hex[3] === hex[4] && hex[5] === hex[6] ? `#${hex[1]}${hex[3]}${hex[5]}` : hex;   // as the engine shortens it
function setColor(hex) {
  const from = palette[chosen].hex; if (hex === from) return;
  const shared = palette.some((c, i) => i !== chosen && (c.hex === from || c.hex === hex));
  palette[chosen].hex = hex; showEditor();
  if (!vector?.limited || shared) return;
  for (const item of vector.items) if (item.paint === written(from)) item.paint = written(hex);
  vector.svg = vector.svg.replaceAll(`"${written(from)}"`, `"${written(hex)}"`);
  previewFrame ||= requestAnimationFrame(() => { previewFrame = 0; if (vector?.limited) { vector.bitmap = makeBitmap(); viewChanged(); } });
}
let lastMix = {};                          // quick key presses on one color also count as one step
function mix(apply) {
  const now = performance.now(), more = lastMix.i === chosen && now - lastMix.t < 1000; lastMix = {i: chosen, t: now};
  if (!mixing) { if (!more) keepStep(); mixing = true; $('undo').hidden = false; }
  clearTimeout(waiting); waiting = 0; if (worker) endWork(); refreshActions(); apply();
}
function mixed() { if (mixing) { mixing = false; changed(); } }

$('rows').addEventListener('change', e => {
  const p = picture.palettes[+e.target.value]; keepStep(); settings.count = p.length; remember();
  palette = p.map(hex => ({hex, a: 255})); chosen = -1; stopPicking(); changed();
  $('rows').querySelector(':checked')?.focus({preventScroll: true});
});
$('swatches').addEventListener('click', e => {
  if (e.target.closest('.remove')) { removeColor(); return; }
  if (e.target.closest('#add')) {
    keepStep(); palette.push({hex: missingColor(picture.colors, palette.map(c => c.hex)), a: 255}); chosen = palette.length - 1; stopPicking(); changed(); swatchButton(chosen)?.focus({preventScroll: true}); return;
  }
  const s = e.target.closest('.swatch'); if (s) choose(+s.dataset.i === chosen ? -1 : +s.dataset.i);
});
$('swatches').addEventListener('keydown', e => { if ((e.key === 'Delete' || e.key === 'Backspace') && +e.target.dataset.i === chosen) { e.preventDefault(); removeColor(); } });
$('undo').onclick = () => { if (!steps.length) return; palette = steps.pop(); chosen = -1; mixing = false; lastMix = {}; stopPicking(); changed(); };
$('color').addEventListener('input', () => mix(() => setColor($('color').value)));
for (const type of ['change', 'blur']) { $('color').addEventListener(type, mixed); $('opacity').addEventListener(type, mixed); }
$('opacity').addEventListener('pointerup', mixed);   // dragged away and back: no change event comes
$('hex').addEventListener('focus', () => $('hex').select());
$('hex').addEventListener('input', () => { const hex = readHex($('hex').value); $('hex').toggleAttribute('aria-invalid', false); if (hex && $('hex').value.replace('#', '').length === 6) mix(() => setColor(hex)); });
$('hex').addEventListener('change', () => {
  const hex = readHex($('hex').value);
  if (!hex) { $('hex').setAttribute('aria-invalid', 'true'); return; }
  if (hex !== palette[chosen].hex) mix(() => setColor(hex)); $('hex').value = hex; mixed();
});
$('hex').addEventListener('keydown', e => { if (e.key === 'Enter') $('hex').blur(); });
$('opacity').addEventListener('input', () => mix(() => { palette[chosen].a = Math.round($('opacity').value * 2.55); showEditor(); }));

/* ------------------------------------------------------------- eyedropper */
function startPicking() { picking = true; aimed = null; stage.classList.add('picking'); $('aim').hidden = false; $('dropper').setAttribute('aria-pressed', 'true'); redraw(); }
function stopPicking() {
  if (!picking) return;
  picking = false; stage.classList.remove('picking'); $('aim').hidden = $('loupe').hidden = true; $('dropper').setAttribute('aria-pressed', 'false'); redraw();
}
const LENS = 11;                           // pixels across the magnifier
function aimAt(p, pointer) {
  const {canvas} = picture, x = Math.floor((p.x - cam.x) / cam.s * canvas.width / picture.w), y = Math.floor((p.y - cam.y) / cam.s * canvas.height / picture.h);
  const inside = x >= 0 && y >= 0 && x < canvas.width && y < canvas.height, px = inside && canvas.getContext('2d').getImageData(x, y, 1, 1).data;
  aimed = px && px[3] > 127 ? toHex([px[0], px[1], px[2]]) : null;
  $('loupe').hidden = !aimed; if (!aimed) return;
  const lens = $('lens').getContext('2d'), size = $('lens').width, cell = size / LENS, half = (LENS - 1) / 2;
  lens.clearRect(0, 0, size, size); lens.imageSmoothingEnabled = false; lens.drawImage(canvas, x - half, y - half, LENS, LENS, 0, 0, size, size);
  lens.lineWidth = 6; lens.strokeStyle = '#0008'; lens.strokeRect(half * cell, half * cell, cell, cell); lens.lineWidth = 3; lens.strokeStyle = '#fff'; lens.strokeRect(half * cell, half * cell, cell, cell);
  const w = 122, h = 154, touch = pointer !== 'mouse';                      // a finger hides what is under it, so sit above
  let left = touch ? p.x - w / 2 : p.x + 20, top = touch ? p.y - h - 28 : p.y + 20;
  if (!touch && left + w > stageW - 8) left = p.x - w - 20;
  if (!touch && top + h > stageH - 8) top = p.y - h - 20;
  if (touch && top < 8) { top = 8; left = p.x + (p.x > stageW / 2 ? -w - 40 : 40); }
  $('loupe').style.transform = `translate(${clamp(left, 8, stageW - w - 8)}px,${clamp(top, 8, stageH - h - 8)}px)`;
  $('lens').style.setProperty('--c', aimed); $('lensHex').textContent = aimed;
}
function takeAim() {
  const hex = aimed; if (!hex) return;
  stopPicking(); if (hex === palette[chosen].hex) return;
  keepStep(); setColor(hex); changed();
}
$('dropper').onclick = () => { if (picking) stopPicking(); else startPicking(); };
$('aimOff').onclick = stopPicking;

/* ================================================================ editing */
// Shapes are picked on the canvas and changed in edit.js; the SVG text is then written anew.
let edit = null;                           // {doc, state, picked, past, future, base, saved}; base: the traced vector
let editing = false, tool = 'shape', spaceHeld = false;
let marquee = null, pickFrom = null, hovered = null, seed = null;   // seed: the shape a color selection grew from
let inkStart = null, inkFrame = 0, outlines = null;
const mac = /Mac|iP/.test(navigator.platform);
const edited = () => !!edit && edit.state !== edit.doc.first, unsaved = () => edited() && edit.saved !== edit.state;
const handed = () => tool === 'hand' || spaceHeld;
const reach = () => vector.limited ? 0 : settings.reach;      // a palette has exact colors already

const pathOf = (cache => shape => { let p = cache.get(shape); if (!p) cache.set(shape, p = new Path2D(shape.d)); return p; })(new WeakMap());
const inPicture = p => [(p.x - cam.x) / cam.s * vector.vw / picture.w, (p.y - cam.y) / cam.s * vector.vh / picture.h];
function shapeAt(p) {
  const [x, y] = inPicture(p); view.setTransform(1, 0, 0, 1, 0, 0);
  return edit.state.shapes.find(s => s.box[0] <= x && s.box[1] <= y && s.box[2] >= x && s.box[3] >= y && view.isPointInPath(pathOf(s), x, y)) || null;
}
function reachedFrom(shape, one) {         // what a click on this shape means with the tool in hand
  if (tool === 'color') return sameColor(edit.doc, edit.state, shape, reach());
  return one ? [shape] : withGroups(edit.state, [shape]);
}
function select(list) { commitInk(); edit.picked = new Set(list); outlines = null; showEdit(); redraw(); }
function pickAt(e, p) {
  const again = e.timeStamp - lastTap.t < 320 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 6 && !marquee;
  lastTap = {t: e.timeStamp, ...p};
  let list;
  if (marquee) {
    const [a, b] = marquee.map(inPicture); marquee = null;
    list = inside(edit.state, [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]);
    list = tool === 'color' ? [...new Set(list.flatMap(s => reachedFrom(s)))] : withGroups(edit.state, list); seed = null;
    if (!e.altKey && (e.shiftKey || e.metaKey || e.ctrlKey)) { select([...edit.picked, ...list]); return; }
  } else {
    const shape = shapeAt(p); seed = tool === 'color' ? shape : null;
    list = shape ? reachedFrom(shape, again && !e.shiftKey) : [];
    if (!e.altKey && (e.shiftKey || e.metaKey || e.ctrlKey || e.pointerType === 'touch')) {      // add, or take out what was already in
      const next = new Set(edit.picked), out = next.has(shape); for (const s of list) out ? next.delete(s) : next.add(s);
      select(next); return;
    }
  }
  if (e.altKey) { const next = new Set(edit.picked); for (const s of list) next.delete(s); select(next); } else select(list);
}
function hover(p) {
  const next = p && !handed() ? shapeAt(p) : null; if (next === hovered) return;
  hovered = next; if (editing) redraw();
}
const PICK = '#1677ff';
function drawPicked(box) {                 // blue inside white, so it shows on any color
  const k = box[2] / vector.vw;
  view.setTransform(k, 0, 0, box[3] / vector.vh, box[0], box[1]); view.lineJoin = 'round';
  const trace = (path, ...pens) => { for (const [width, color] of pens) { view.lineWidth = width * dpr / k; view.strokeStyle = color; view.stroke(path); } };
  if (!outlines) { outlines = new Path2D(); for (const s of edit.picked) outlines.addPath(pathOf(s)); }
  if (hovered && !marquee && !edit.picked.has(hovered)) trace(pathOf(hovered), [3, '#fffc'], [1.25, PICK]);
  if (edit.picked.size) { view.fillStyle = '#1677ff2e'; view.fill(outlines); trace(outlines, [4.5, '#fff'], [2.25, PICK]); }
  view.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (marquee) {
    const [a, b] = marquee, rect = [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y)];
    view.fillStyle = '#1677ff1f'; view.fillRect(...rect); view.lineWidth = 1; view.strokeStyle = PICK; view.strokeRect(...rect);
  }
}

/* one change: a new state, a new SVG, one step to undo */
function setState(state, picked, repaint = true) {
  edit.state = state; edit.picked = new Set(picked); outlines = hovered = null;
  if (state === edit.doc.first) vector = edit.base;
  else {
    const {base} = edit, svg = writeSvg(edit.doc, state), old = vector;
    vector = {...(repaint ? readSvg(svg) : old), svg, limited: base.limited, opaque: base.opaque && !state.cut};
    if (repaint) vector.bitmap = makeBitmap();
    vector.facts = {...base.facts, fShapes: state.shapes.length.toLocaleString(), fBytes: bytesText(new Blob([svg]).size)};
  }
  showResult(vector); showEdit();
}
const moment = () => ({state: edit.state, picked: edit.picked});
function record(from = moment()) { edit.past.push(from); if (edit.past.length > 100) edit.past.shift(); edit.future = []; }
function change({state, picked}, repaint) { record(); setState(state, picked, repaint); }
function travel(from, to) { commitInk(); const next = edit[from].pop(); if (!next) return; edit[to].push(moment()); seed = null; setState(next.state, next.picked); }
const act = {
  undo: () => travel('past', 'future'), redo: () => travel('future', 'past'),
  group: () => { commitInk(); if (edit.picked.size) change(group(edit.doc, edit.state, [...edit.picked], reach(), seed)); },
  ungroup: () => { commitInk(); if ([...edit.picked].some(s => s.group !== null)) change(ungroup(edit.state, [...edit.picked])); },
  remove: () => { commitInk(); if (edit.picked.size) change(remove(edit.state, [...edit.picked])); },
  all: () => select(edit.state.shapes), none: () => select([]),
  invert: () => select(edit.state.shapes.filter(s => !edit.picked.has(s))),
  tool: name => { tool = name; seed = null; hover(null); stage.classList.toggle('hand', handed()); for (const b of $('tools').querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', b.dataset.tool === tool); },
};

/* color: a drag in the picker is one step */
function commitInk() { if (!inkStart) return; if (inkFrame) { cancelAnimationFrame(inkFrame); inkFrame = 0; paintInk(); } if (edit.state !== inkStart.state) record(inkStart); inkStart = null; showEdit(); }
let inkNext = '';
function paintInk() { const {state, picked} = recolor(edit.doc, inkStart.state, [...inkStart.picked], inkNext); setState(state, picked); }
function inkTo(hex) { inkStart ??= moment(); inkNext = hex; inkFrame ||= requestAnimationFrame(() => { inkFrame = 0; if (inkStart) paintInk(); }); }
function inkOnce(hex) { commitInk(); if (edit.picked.size) change(recolor(edit.doc, edit.state, [...edit.picked], hex)); }
$('ink').addEventListener('input', () => inkTo($('ink').value));
for (const type of ['change', 'blur']) $('ink').addEventListener(type, commitInk);
$('inkHex').addEventListener('focus', () => $('inkHex').select());
$('inkHex').addEventListener('input', () => $('inkHex').removeAttribute('aria-invalid'));
$('inkHex').addEventListener('change', () => { const hex = readHex($('inkHex').value); hex ? inkOnce(hex) : $('inkHex').setAttribute('aria-invalid', 'true'); });
$('inkHex').addEventListener('keydown', e => { if (e.key === 'Enter') $('inkHex').blur(); });
$('inks').onclick = e => { const {hex} = e.target.dataset; if (hex) inkOnce(hex); };

/* the panel */
const colorsIn = list => { const area = new Map(); for (const s of list) { const c = colorOf(edit.doc, s); area.set(c, (area.get(c) || 0) + s.area); } return [...area].sort((p, q) => q[1] - p[1]).map(([hex]) => hex); };
const plural = (n, one) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;
function showEdit() {
  if (!edit) return;
  const {state, picked} = edit, list = [...picked], colors = colorsIn(list), grouped = new Set(list.map(s => s.group)), only = grouped.size === 1 && list[0].group !== null;
  $('editUndo').disabled = !edit.past.length && !inkStart; $('editRedo').disabled = !edit.future.length;
  $('picked').textContent = list.length ? `${plural(list.length, 'shape')} selected` : 'Nothing selected';
  $('pickedNote').textContent = !list.length ? (touchDevice ? 'Tap shapes to add or remove them.' : 'Click a shape, or drag a box around several. Shift adds to the selection.')
    : only && list.length > 1 ? `This group has ${plural(colors.length, 'color')}, so it stays ${plural(list.length, 'shape')}. Give it one color to make it a single shape.` : '';
  $('pickedNote').hidden = !$('pickedNote').textContent; $('pickedTools').hidden = !list.length; $('reachField').hidden = vector.limited;
  if (list.length) {
    $('inks').hidden = colors.length < 2 || colors.length > 24;
    const inks = $('inks').hidden ? '' : colors.map(hex => `<button type="button" data-hex="${hex}" style="--c:${hex}" aria-label="Make it all ${hex}" title="Make it all ${hex}"></button>`).join('');
    if ($('inks').innerHTML !== inks) $('inks').innerHTML = inks;
    $('inkWell').style.setProperty('--c', colors[0]); if (!inkStart) $('ink').value = colors[0];
    if (document.activeElement !== $('inkHex')) { $('inkHex').value = colors.length > 1 ? '' : colors[0]; $('inkHex').placeholder = plural(colors.length, 'color'); $('inkHex').removeAttribute('aria-invalid'); }
    $('doGroup').hidden = only && withGroups(state, list).length === list.length; $('doUngroup').hidden = !list.some(s => s.group !== null);
  }
  $('noGroups').hidden = !!state.groups.length; $('groups').hidden = !state.groups.length;
  const typing = $('groups').contains(document.activeElement) && document.activeElement.closest('li')?.dataset.id;
  $('groups').replaceChildren(...state.groups.map(({id, name}) => {
    const li = document.createElement('li'), members = state.shapes.filter(s => s.group === id); li.dataset.id = id;
    if (members.every(s => picked.has(s))) li.setAttribute('aria-current', 'true');
    li.innerHTML = `<span class="strip" title="${plural(members.length, 'shape')}">${colorsIn(members).slice(0, 5).map(hex => `<i style="background:${hex}"></i>`).join('')}</span><input type="text" maxlength="60" autocomplete="off" spellcheck="false" aria-label="Group name"><button type="button" title="Ungroup"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 15v5h-5M4 4l6 6M20 20l-6-6"/></svg></button>`;
    li.querySelector('input').value = name; li.querySelector('button').ariaLabel = `Ungroup ${name}`;
    return li;
  }));
  if (typing) $('groups').querySelector(`[data-id="${typing}"] input`)?.focus({preventScroll: true});
}
const groupOf = e => { const li = e.target.closest('li'); return li && edit.state.groups.find(g => g.id === +li.dataset.id); };
const selectGroup = g => { seed = null; select(edit.state.shapes.filter(s => s.group === g.id)); };
$('groups').addEventListener('click', e => {
  const g = groupOf(e); if (!g) return;
  selectGroup(g); if (e.target.closest('button')) act.ungroup();
});
$('groups').addEventListener('change', e => { const g = groupOf(e), name = e.target.value.trim(); if (name && name !== g.name) change({state: rename(edit.state, g.id, name), picked: edit.picked}, false); else e.target.value = g.name; });
$('groups').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('input')) e.target.blur(); });

function showReach() { const v = settings.reach; $('reachText').textContent = v ? `Within ${v}` : 'Exact'; $('reach').setAttribute('aria-valuetext', $('reachText').textContent); $('reach').style.setProperty('--p', `${v * 2.5}%`); }
$('reach').value = settings.reach; showReach();
$('reach').addEventListener('input', () => { settings.reach = +$('reach').value; showReach(); if (seed && tool === 'color') select(sameColor(edit.doc, edit.state, seed, reach())); });
$('reach').addEventListener('change', remember);

/* opening and closing */
function layoutEdit() {
  const locked = !editing && edited();
  stage.classList.toggle('editing', editing); stage.classList.toggle('hand', editing && handed());
  $('tools').hidden = $('editing').hidden = !editing; $('edit').hidden = $('choose').hidden = editing; $('choose').nextElementSibling.hidden = editing;
  $('locked').hidden = !locked; for (const s of document.querySelectorAll('.tracing')) s.hidden = editing || locked;
}
function openEdit() {
  if ($('edit').disabled) return;
  stopPicking(); say();
  edit ??= (doc => ({doc, state: doc.first, picked: new Set(), past: [], future: [], base: vector, saved: null}))(readDoc(vector.svg));
  editing = true; layoutEdit(); showEdit(); redraw(); stage.focus({preventScroll: true, focusVisible: false});
}
function closeEdit() {
  commitInk(); editing = false; spaceHeld = false; marquee = hovered = seed = null; edit.picked = new Set(); outlines = null;
  if (!edited()) edit = null;
  layoutEdit(); refreshActions(); redraw(); $('edit').focus({preventScroll: true});
}
function dropEdits() { inkStart = null; cancelAnimationFrame(inkFrame); inkFrame = 0; edit = null; editing = false; marquee = hovered = seed = outlines = null; layoutEdit(); }
$('edit').onclick = openEdit; $('editDone').onclick = closeEdit;
$('discard').onclick = async () => { if (await mayLose('Discard your edits?', 'Discard') !== 'go') return; const {base} = edit; dropEdits(); showResult(base); $('edit').focus({preventScroll: true}); };
$('tools').addEventListener('click', e => { const name = e.target.closest('[data-tool]')?.dataset.tool; if (name) act.tool(name); });
$('editUndo').onclick = act.undo; $('editRedo').onclick = act.redo;
$('doGroup').onclick = act.group; $('doUngroup').onclick = act.ungroup; $('doRemove').onclick = act.remove;
function mayLose(question, go) {           // resolves to '' or 'go'
  const box = $('leave'); if (box.open) return Promise.resolve('');
  $('hLeave').textContent = question; $('leaveGo').textContent = go; box.returnValue = ''; box.showModal();
  return new Promise(done => box.addEventListener('close', () => done(box.returnValue), {once: true}));
}
addEventListener('beforeunload', e => { if (unsaved()) e.preventDefault(); });

/* shortcuts */
const CMD = mac ? '⌘' : 'Ctrl+', SHIFT = mac ? '⇧' : 'Shift+';
$('keys').lastElementChild.innerHTML = [['Select shapes', 'V'], ['Select the same color', 'W'], ['Move the view', 'H or Space'], ['Add or take out', 'Shift-click'], ['Take out', mac ? 'Option-click' : 'Alt-click'], ['One shape in a group', 'Double-click'],
  ['Select all', `${CMD}A`], ['Invert selection', `${SHIFT}${CMD}I`], ['Select nothing', 'Esc'], ['Group', `${CMD}G`], ['Ungroup', `${SHIFT}${CMD}G`], ['Remove', 'Delete'], ['Undo', `${CMD}Z`], ['Redo', `${SHIFT}${CMD}Z`]]
  .map(([what, key]) => `<dt>${what}</dt><dd>${key}</dd>`).join('');
$('editUndo').title += ` (${CMD}Z)`; $('editRedo').title += ` (${SHIFT}${CMD}Z)`; $('doGroup').title = `${CMD}G`; $('doUngroup').title = `${SHIFT}${CMD}G`; $('doRemove').title = 'Delete';
addEventListener('keydown', e => {
  if (!editing || $('leave').open || e.target.closest?.('input[type=text], input[type=number]')) return;
  const key = e.key.toLowerCase(), cmd = e.metaKey || e.ctrlKey;
  let run = null;
  if (cmd && !e.altKey) run = e.shiftKey ? {z: act.redo, g: act.ungroup, a: act.none, i: act.invert}[key] : {z: act.undo, y: act.redo, g: act.group, a: act.all}[key];
  else if (!cmd && !e.altKey) {
    run = {v: () => act.tool('shape'), w: () => act.tool('color'), h: () => act.tool('hand'), escape: act.none, delete: act.remove, backspace: act.remove}[key];
    if (key === ' ' && !e.target.closest?.('button, input, summary, label')) run = () => { spaceHeld = true; hover(null); stage.classList.add('hand'); };
  }
  if (run) { e.preventDefault(); if (!e.repeat || key === 'z' || key === 'y') run(); }
}, true);
const letSpaceGo = () => { if (spaceHeld) { spaceHeld = false; stage.classList.toggle('hand', editing && handed()); } };
addEventListener('keyup', e => { if (e.key === ' ') letSpaceGo(); });
addEventListener('blur', letSpaceGo);

/* =============================================================== controls */
segmented('mode', MODE, () => { stopPicking(); showPalette(); convert(); refreshActions(); });
segmented('qual', QUALITY, () => { refreshActions(); convert(); });
segmented('fmt', FORMAT, () => { say(); refreshActions(); });
segmented('preset', PRESET, () => { fillSize(); refreshActions(); if (settings.preset === 'own' && !touchDevice) $('w').focus(); });
const detail = $('detail');
function showDetail() {
  const v = settings.detail, text = v < -5 ? 'Much simpler' : v < 0 ? 'Simpler' : v === 0 ? 'Standard' : v <= 5 ? 'Finer' : 'Finest';
  $('detailText').textContent = text; detail.setAttribute('aria-valuetext', text); detail.style.setProperty('--p', `${(v + 10) * 5}%`);
}
detail.value = settings.detail; showDetail();
detail.addEventListener('input', () => { settings.detail = +detail.value; showDetail(); });
detail.addEventListener('change', () => { remember(); convertSoon(300); });
detail.addEventListener('dblclick', () => { detail.value = settings.detail = 0; showDetail(); detail.dispatchEvent(new Event('change')); });
$('cancel').onclick = () => { if (worker) pauseWork('Stopped'); else convert(); };
refreshActions();

/* ================================================================= sample */
// Drawn here, so the page opens with something to try.
{
  const canvas = makeCanvas(720, 540), x = canvas.getContext('2d', {willReadFrequently: true}); x.scale(1.5, 1.5);
  const shape = (colour, d) => { x.fillStyle = colour; x.fill(new Path2D(d)); };
  const sky = x.createLinearGradient(0, 0, 0, 260); sky.addColorStop(0, '#2f7fb8'); sky.addColorStop(1, '#ffd9a0'); x.fillStyle = sky; x.fillRect(0, 0, 480, 360);
  x.fillStyle = '#fff3c4'; x.beginPath(); x.arc(352, 128, 38, 0, 7); x.fill();
  shape('#d98f6c', 'M0 214L70 160L128 204L206 130L290 212L350 176L480 226V360H0Z'); shape('#b86a52', 'M206 130L290 212L244 206L226 222L204 188Z');
  shape('#1d6a72', 'M0 236Q120 214 240 240T480 232V360H0Z'); shape('#14505a', 'M0 292Q160 268 300 300T480 290V360H0Z');
  shape('#f7f2e4', 'M150 262L236 262L222 286H166Z'); shape('#e8472b', 'M190 254V140Q246 190 244 254Z'); shape('#fff', 'M184 254V160Q142 206 140 254Z'); shape('#3a2418', 'M185 134h4v130h-4Z');
  x.lineWidth = 2; x.strokeStyle = '#7fc1bd';
  for (let i = 0; i < 16; i++) { const a = i * 97 % 440, b = 252 + i * 31 % 90; if (Math.abs(a - 180) > 80 || b > 296) x.stroke(new Path2D(`M${a} ${b}q12 -5 26 0`)); }
  x.strokeStyle = '#2b3340';
  for (const [a, b] of [[88, 80], [118, 62], [138, 92]]) x.stroke(new Path2D(`M${a - 11} ${b - 4}q7 -3 11 4q4 -7 11 -4`));
  show({canvas, w: 720, h: 540, name: 'Sample picture', sample: true});
}
