import EXAMPLE from './data/example.json';
import { ang, ap, mul, R, S, T, wrap } from './math.js';
import { idbGet, idbSet } from './storage.js';

const $ = id => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const COL = { R: '#2fd27f', L: '#4d96ff', C: '#ff4d6d' };
const SIDE = { R: 'near side', L: 'far side', C: 'centre' };
const PAL = [[255,170,90],[110,150,255],[80,215,140],[255,110,110],[120,190,255],[90,230,170],[255,140,200],[250,215,90],[140,130,255],[60,220,120],[210,140,80],[255,80,80],[160,230,255],[230,160,255]];
const sideOf = n => /[._]R$/.test(n) ? 'R' : /[._]L$/.test(n) ? 'L' : 'C';
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ic = (n, cls = 'i') => `<svg class="${cls}"><use href="#i-${n}"/></svg>`;

// ================= state =================
let P = null;                                    // project: { name, W, H, img, labels, parts(=layers), joints, bones, spacing }
let step = 'layers', tool = 'paint', pose = {}, selBone = null, selPart = 0, hover = null, drag = null;
let undoS = [], redoS = [], dirty = false, selJoint = null;
let brush = null, stroke = null, wpaint = null, spaceDown = false, pan = null;
let view = { z: 1, x: 0, y: 0 };
const opt = { pR: 18, smart: false, tol: 40, ovA: 45, bgTol: 40, wR: 40, wS: 35, wMode: 'add', wTarget: 'auto', ik: true, near: false, far: false, mid: false };
const vis = { skel: false, mesh: false, heat: false, ref: false };
const hidden = new Set(); let tailOf = {};
const TOOLS = {
  layers:   [['paint', 'brush', 'Paint', 'B'], ['erase', 'erase', 'Erase', 'E'], ['behind', 'behind', 'Behind', 'U'], '|', ['pan', 'hand', 'Pan', 'H']],
  skeleton: [['select', 'move', 'Select', 'V'], ['addbone', 'bone', 'Add bone', 'A'], '|', ['pan', 'hand', 'Pan', 'H']],
  weights:  [['wbrush', 'drop', 'Brush', 'B'], ['select', 'move', 'Pick bone', 'V'], '|', ['pan', 'hand', 'Pan', 'H']],
  pose:     [['pose', 'pose', 'Pose', 'V'], '|', ['pan', 'hand', 'Pan', 'H']],
};
const DEF_TOOL = { layers: 'paint', skeleton: 'select', weights: 'wbrush', pose: 'pose' };

const byName = () => Object.fromEntries(P.bones.map(b => [b.name, b]));
function indexJoints() { tailOf = {}; const by = byName(); P.bones.forEach(b => { tailOf[b.tail] = b.name; b.connected = !!(b.parent && by[b.parent] && by[b.parent].tail === b.head); }); }
function rootBoneOf(j) { const b = P.bones.find(x => x.head === j); return b ? b.name : null; }
const restView = () => step === 'layers' || step === 'skeleton';

// ================= skeleton =================
function solve() {
  const by = byName(), geo = {}, world = {}, base = {}, done = new Set(), J = P.joints;
  const visit = (n, d) => {
    if (done.has(n) || d > 300) return; const b = by[n]; if (b.parent && by[b.parent]) visit(b.parent, d + 1);
    const h = J[b.head], t = J[b.tail], p = pose[n] || {}, r = p.rotation || 0, s = p.scale || [1, 1], tr = p.translate || [0, 0];
    const phi = Math.atan2(t[1] - h[1], t[0] - h[0]) * 180 / Math.PI; let bs = [1, 0, 0, 1, 0, 0];
    if (b.parent && geo[b.parent]) { const g = ap(geo[b.parent], h), w = ap(world[b.parent], h); bs = mul(T(g[0]-w[0], g[1]-w[1]), world[b.parent]); }
    base[n] = bs;
    world[n] = mul(mul(mul(mul(bs, T(tr[0], tr[1])), T(h[0], h[1])), R(r)), T(-h[0], -h[1]));
    geo[n] = mul(mul(mul(mul(mul(world[n], T(h[0], h[1])), R(phi)), S(s[0], s[1])), R(-phi)), T(-h[0], -h[1]));
    done.add(n);
  };
  P.bones.forEach(b => visit(b.name, 0));
  return { geo, world, base };
}
function jointPos(sol) {
  const Q = {}, J = P.joints, rest = restView();
  for (const b of P.bones) { const g = rest ? [1, 0, 0, 1, 0, 0] : sol.geo[b.name];
    if (!(b.head in Q) || !tailOf[b.head]) Q[b.head] = Q[b.head] || ap(g, J[b.head]); Q[b.tail] = ap(g, J[b.tail]); }
  for (const j in J) if (!(j in Q)) Q[j] = J[j].slice();
  return Q;
}

// ================= images =================
function loadImg(src) { return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('the image could not be read')); im.src = src; }); }
function pixelsOf(im, w, h) { const c = document.createElement('canvas'); c.width = w || im.naturalWidth; c.height = h || im.naturalHeight; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0, c.width, c.height); return x.getImageData(0, 0, c.width, c.height).data; }
function maskURI(get, w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'), d = x.createImageData(w, h);
  for (let i = 0; i < w * h; i++) { d.data[i*4] = get(i); d.data[i*4+3] = 255; } x.putImageData(d, 0, 0); return c.toDataURL('image/png'); }
function imageURI() { const c = document.createElement('canvas'); c.width = P.W; c.height = P.H; const x = c.getContext('2d'), d = x.createImageData(P.W, P.H); d.data.set(P.img); x.putImageData(d, 0, 0); return c.toDataURL('image/png'); }

// ================= layer building =================
function chamfer(seed, w, h) {
  const INF = 1e9, d = new Float32Array(w * h); for (let i = 0; i < w * h; i++) d[i] = seed[i] ? 0 : INF; const a = 1, b = 1.4142;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; let v = d[i]; if (!v) continue;
    if (x > 0) v = Math.min(v, d[i-1] + a); if (y > 0) { v = Math.min(v, d[i-w] + a); if (x > 0) v = Math.min(v, d[i-w-1] + b); if (x < w-1) v = Math.min(v, d[i-w+1] + b); } d[i] = v; }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) { const i = y * w + x; let v = d[i]; if (!v) continue;
    if (x < w-1) v = Math.min(v, d[i+1] + a); if (y < h-1) { v = Math.min(v, d[i+w] + a); if (x < w-1) v = Math.min(v, d[i+w+1] + b); if (x > 0) v = Math.min(v, d[i+w-1] + b); } d[i] = v; }
  return d;
}
function pushPull(rgb, wt, w, h) {
  const lv = [{ rgb, wt, w, h }];
  while (lv[lv.length-1].w > 1 || lv[lv.length-1].h > 1) {
    const c = lv[lv.length-1], nw = Math.ceil(c.w / 2), nh = Math.ceil(c.h / 2), r = new Float32Array(nw * nh * 3), q = new Float32Array(nw * nh);
    for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) { const i = y * c.w + x, j = (y >> 1) * nw + (x >> 1), a = c.wt[i]; if (!a) continue; q[j] += a; r[j*3] += c.rgb[i*3]*a; r[j*3+1] += c.rgb[i*3+1]*a; r[j*3+2] += c.rgb[i*3+2]*a; }
    for (let j = 0; j < nw * nh; j++) if (q[j] > 0) { r[j*3] /= q[j]; r[j*3+1] /= q[j]; r[j*3+2] /= q[j]; q[j] = Math.min(1, q[j]); }
    lv.push({ rgb: r, wt: q, w: nw, h: nh });
  }
  for (let l = lv.length - 2; l >= 0; l--) {
    const c = lv[l], u = lv[l+1];
    for (let y = 0; y < c.h; y++) {
      const fy = Math.max(0, Math.min(u.h - 1, (y + 0.5) / 2 - 0.5)), y0 = Math.floor(fy), y1 = Math.min(u.h - 1, y0 + 1), ty = fy - y0;
      for (let x = 0; x < c.w; x++) {
        const i = y * c.w + x, a = c.wt[i]; if (a >= 1) continue;
        const fx = Math.max(0, Math.min(u.w - 1, (x + 0.5) / 2 - 0.5)), x0 = Math.floor(fx), x1 = Math.min(u.w - 1, x0 + 1), tx = fx - x0;
        for (let k = 0; k < 3; k++) { const v = (u.rgb[(y0*u.w+x0)*3+k]*(1-tx) + u.rgb[(y0*u.w+x1)*3+k]*tx)*(1-ty) + (u.rgb[(y1*u.w+x0)*3+k]*(1-tx) + u.rgb[(y1*u.w+x1)*3+k]*tx)*ty; c.rgb[i*3+k] = c.rgb[i*3+k] * a + v * (1 - a); }
        c.wt[i] = 1;
      }
    }
  }
  return rgb;
}
function bonesOf(p) {
  const by = byName(), list = p.bones.filter(b => by[b]);
  const par = p.parentInfluence && by[p.parentInfluence] && !list.includes(p.parentInfluence) ? p.parentInfluence : null;
  return { list: par ? list.concat([par]) : list, pi: par ? list.length : -1 };
}
function autoWeights(p, V) {
  const J = P.joints, by = byName(), { list, pi } = bonesOf(p), n = V.length / 2, nb = Math.max(1, list.length), Wd = new Float32Array(n * nb);
  if (list.length <= 1) { for (let i = 0; i < n; i++) Wd[i * nb] = 1; return { list: list.slice(), W: Wd }; }
  const segs = list.map(bn => { const b = by[bn], a = J[b.head], c = J[b.tail], dx = c[0]-a[0], dy = c[1]-a[1], L = Math.hypot(dx, dy) || 1; return [a, dx / L, dy / L, L]; });
  const ws = new Float32Array(nb);
  for (let i = 0; i < n; i++) {
    const vx = V[i*2], vy = V[i*2+1];
    for (let k = 0; k < nb; k++) { const [a, ux, uy, L] = segs[k], px = vx - a[0], py = vy - a[1], t = px * ux + py * uy, sd = Math.abs(px * uy - py * ux);
      let d = Math.max(0, -t) + Math.max(0, t - L) + 0.3 * sd; if (k === pi) d = d * 2.2 + 12; ws[k] = 1 / Math.pow(d + 8, 4); }
    const top = Array.from(ws.keys()).sort((a, b) => ws[b] - ws[a]).slice(0, 3); let s = 0; top.forEach(k => s += ws[k]); top.forEach(k => Wd[i * nb + k] = ws[k] / s);
  }
  return { list, W: Wd };
}
function autoAssignBones() {
  const by = byName(), W = P.W, H = P.H, owner = {};
  for (const b of P.bones) {
    const a = P.joints[b.head], c = P.joints[b.tail], cnt = new Map();
    for (let s = 0; s <= 10; s++) { const x = Math.round(a[0] + (c[0]-a[0]) * s / 10), y = Math.round(a[1] + (c[1]-a[1]) * s / 10);
      if (x < 0 || y < 0 || x >= W || y >= H) continue; const l = P.labels[y * W + x]; if (l) cnt.set(l, (cnt.get(l) || 0) + 1); }
    let best = 0, bl = 0; cnt.forEach((v, l) => { if (v > best) { best = v; bl = l; } }); if (best >= 3) owner[b.name] = bl - 1;
  }
  P.parts.forEach((p, k) => {
    if (!p.bonesAuto) return;
    let bs = P.bones.filter(b => owner[b.name] === k).map(b => b.name);
    if (!bs.length && P.bones.length && p.built) {
      const [x, y, w, h] = p.built.rect, cx = x + w / 2, cy = y + h / 2; let bd = 1e9, bb = null;
      for (const b of P.bones) { const a = P.joints[b.head], c = P.joints[b.tail], dx = c[0]-a[0], dy = c[1]-a[1], L2 = dx*dx + dy*dy || 1, t = Math.max(0, Math.min(1, ((cx-a[0])*dx + (cy-a[1])*dy) / L2)), d = Math.hypot(a[0] + t*dx - cx, a[1] + t*dy - cy); if (d < bd) { bd = d; bb = b.name; } }
      bs = bb ? [bb] : [];
    }
    p.bones = bs;
    const root = bs.find(n => !bs.includes(by[n].parent)); p.parentInfluence = bs.length > 1 && root && by[root].parent ? by[root].parent : null;
  });
}
function buildPart(k) {
  const p = P.parts[k], lab = k + 1, W = P.W, H = P.H, Lb = P.labels, img = P.img;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) { const o = y * W; for (let x = 0; x < W; x++) if (Lb[o + x] === lab) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
  const old = p.built; freeGL(p);
  if (x1 < 0) { p.built = null; return; }
  const Rr = Math.max(7, p.underRadius | 0), s = P.spacing;
  let ux0 = x0 - Rr, uy0 = y0 - Rr, ux1 = x1 + Rr, uy1 = y1 + Rr;
  if (p.under) for (let y = 0; y < H; y++) { const o = y * W; for (let x = 0; x < W; x++) if (p.under[o + x]) { if (x < ux0) ux0 = x; if (x > ux1) ux1 = x; if (y < uy0) uy0 = y; if (y > uy1) uy1 = y; } }
  const gx0 = Math.floor((ux0 - 2) / s), gy0 = Math.floor((uy0 - 2) / s), gx1 = Math.ceil((ux1 + 3) / s), gy1 = Math.ceil((uy1 + 3) / s);
  const cx = gx0 * s, cy = gy0 * s, cw = (gx1 - gx0) * s, ch = (gy1 - gy0) * s, n = cw * ch;
  const own = new Uint8Array(n), front = new Uint8Array(n);
  for (let y = 0; y < ch; y++) { const Y = cy + y; if (Y < 0 || Y >= H) continue;
    for (let x = 0; x < cw; x++) { const X = cx + x; if (X < 0 || X >= W) continue; const l = Lb[Y * W + X], i = y * cw + x; if (l === lab) own[i] = 1; else if (l > lab) front[i] = 1; } }
  const dist = chamfer(own, cw, ch), rgb = new Float32Array(n * 3), wt = new Float32Array(n), alpha = new Uint8Array(n);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const i = y * cw + x, X = cx + x, Y = cy + y, inside = X >= 0 && Y >= 0 && X < W && Y < H, gi = (Y * W + X) * 4;
    if (own[i]) { rgb[i*3] = img[gi]; rgb[i*3+1] = img[gi+1]; rgb[i*3+2] = img[gi+2]; wt[i] = 1; alpha[i] = img[gi+3]; continue; }
    if (front[i] && (dist[i] <= Rr || (inside && p.under && p.under[Y * W + X]))) alpha[i] = 255;
  }
  pushPull(rgb, wt, cw, ch);
  const cvs = document.createElement('canvas'); cvs.width = cw; cvs.height = ch; const ctx = cvs.getContext('2d'), id = ctx.createImageData(cw, ch);
  for (let i = 0; i < n; i++) { id.data[i*4] = rgb[i*3]; id.data[i*4+1] = rgb[i*3+1]; id.data[i*4+2] = rgb[i*3+2]; id.data[i*4+3] = alpha[i]; }
  ctx.putImageData(id, 0, 0);
  const gw = gx1 - gx0, gh = gy1 - gy0, act = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) { let on = 0;
    for (let y = Math.max(0, gy * s - 1); y < Math.min(ch, gy * s + s + 1) && !on; y++) for (let x = Math.max(0, gx * s - 1); x < Math.min(cw, gx * s + s + 1); x++) if (alpha[y * cw + x]) { on = 1; break; }
    act[gy * gw + gx] = on; }
  const vidx = new Int32Array((gw + 1) * (gh + 1)).fill(-1), V = [], keys = [], tris = [];
  const vid = (gx, gy) => { const q = gy * (gw + 1) + gx; if (vidx[q] < 0) { vidx[q] = V.length / 2; V.push((gx0 + gx) * s, (gy0 + gy) * s); keys.push((gx0 + gx) * s + ',' + (gy0 + gy) * s); } return vidx[q]; };
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) if (act[gy * gw + gx]) {
    const a = vid(gx, gy), b = vid(gx + 1, gy), c = vid(gx + 1, gy + 1), d = vid(gx, gy + 1);
    if ((gx + gy) & 1) tris.push(a, b, d, b, c, d); else tris.push(a, b, c, a, c, d);
  }
  const Vf = new Float32Array(V), nv = Vf.length / 2;
  const bt = { rect: [cx, cy, cw, ch], canvas: cvs, V: Vf, keys, tris: new Uint32Array(tris), n: nv };
  bt.auto = autoWeights(p, Vf); bt.skin = bt.auto;
  if (p.painted && old && old.skin) bt.skin = transferWeights(old, bt);
  bt.pos = new Float32Array(nv * 2); bt.heat = new Float32Array(nv); bt.nbr = Array.from({ length: nv }, () => []);
  const es = new Set(), edges = [];
  for (let t = 0; t < tris.length; t += 3) for (const [a, b] of [[tris[t], tris[t+1]], [tris[t+1], tris[t+2]], [tris[t+2], tris[t]]]) {
    const kk = a < b ? a * 1e6 + b : b * 1e6 + a; if (es.has(kk)) continue; es.add(kk); edges.push(a, b); bt.nbr[a].push(b); bt.nbr[b].push(a); }
  bt.edges = new Uint32Array(edges);
  p.built = bt; uploadGL(p);
}
function transferWeights(old, bt) {   // painted weights carry over to the rebuilt mesh, matched by vertex position
  const oi = new Map(old.keys.map((kk, i) => [kk, i])), os = old.skin, onb = os.list.length, by = byName();
  const list = Array.from(new Set(bt.auto.list.concat(os.list.filter(b => by[b])))), nb = list.length, Wd = new Float32Array(bt.n * nb);
  const amap = bt.auto.list.map(b => list.indexOf(b)), omap = os.list.map(b => list.indexOf(b)), anb = bt.auto.list.length;
  for (let i = 0; i < bt.n; i++) { const o = oi.get(bt.keys[i]); let t = 0;
    if (o !== undefined) for (let j = 0; j < onb; j++) if (omap[j] >= 0) { Wd[i*nb + omap[j]] = os.W[o*onb + j]; t += os.W[o*onb + j]; }
    if (t > 1e-6) for (let j = 0; j < nb; j++) Wd[i*nb + j] /= t; else for (let j = 0; j < anb; j++) Wd[i*nb + amap[j]] = bt.auto.W[i*anb + j]; }
  return { list, W: Wd };
}
function buildAll(ks) {
  const t0 = performance.now(); $('busy').style.display = 'block';
  (ks || P.parts.map((_, k) => k)).forEach(k => buildPart(k));
  autoAssignBones();
  P.parts.forEach(p => { if (p.built && p.bonesAuto) { p.built.auto = autoWeights(p, p.built.V); if (!p.painted) p.built.skin = p.built.auto; } });
  $('busy').style.display = 'none';
  return performance.now() - t0;
}
function refreshBinding() { autoAssignBones(); P.parts.forEach(p => { if (!p.built) return; p.built.auto = autoWeights(p, p.built.V); if (!p.painted) p.built.skin = p.built.auto; }); }

// ================= WebGL =================
const cv = $('gl'), gl = cv.getContext('webgl', { premultipliedAlpha: true, antialias: true });
if (gl) gl.getExtension('OES_element_index_uint');
const vsrc = `attribute vec2 p; attribute vec2 uv; attribute float h; uniform vec2 sz; uniform float ps; varying vec2 vUv; varying float vH;
  void main(){ gl_Position = vec4(p.x / sz.x * 2.0 - 1.0, 1.0 - p.y / sz.y * 2.0, 0, 1); vUv = uv; vH = h; gl_PointSize = ps; }`;
const fsrc = `precision mediump float; uniform sampler2D tex; uniform int mode; uniform vec4 col; varying vec2 vUv; varying float vH;
  vec3 heat(float x){ return clamp(vec3(1.5*x, 1.0-abs(2.0*x-1.0)*1.2+0.15, 1.5*(1.0-x)), 0.0, 1.0); }
  void main(){ if (mode == 2) { gl_FragColor = vec4(col.rgb * col.a, col.a); return; }
    if (mode == 3) { vec2 c = gl_PointCoord - 0.5; if (dot(c, c) > 0.25) discard; vec3 k = col.a > 0.5 ? heat(vH) : vec3(1.0); gl_FragColor = vec4(k, 1.0) * 0.95; return; }
    vec4 t = texture2D(tex, vUv); if (t.a < 0.004) discard;
    if (mode == 1) { float g = dot(t.rgb / t.a, vec3(.3,.5,.2)); gl_FragColor = vec4(mix(vec3(g), heat(vH), 0.45 + 0.4 * vH) * t.a, t.a); }
    else gl_FragColor = t; }`;
let prog, loc = {};
function sh(type, src) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
function initGL() {
  prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, vsrc)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fsrc)); gl.linkProgram(prog); gl.useProgram(prog);
  ['p', 'uv', 'h'].forEach(a => loc[a] = gl.getAttribLocation(prog, a)); ['sz', 'tex', 'mode', 'col', 'ps'].forEach(u => loc[u] = gl.getUniformLocation(prog, u));
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
}
function freeGL(p) { const g = p.g; if (!g || !gl) return; [g.pb, g.ub, g.hb, g.ib, g.eb].forEach(b => gl.deleteBuffer(b)); gl.deleteTexture(g.tex); p.g = null; }
function uploadGL(p) {
  if (!gl) return; const b = p.built, [rx, ry, rw, rh] = b.rect, uv = new Float32Array(b.n * 2);
  for (let i = 0; i < b.n; i++) { uv[i*2] = (b.V[i*2] - rx) / rw; uv[i*2+1] = (b.V[i*2+1] - ry) / rh; }
  const g = { pb: gl.createBuffer(), ub: gl.createBuffer(), hb: gl.createBuffer(), ib: gl.createBuffer(), eb: gl.createBuffer(), tex: gl.createTexture() };
  gl.bindBuffer(gl.ARRAY_BUFFER, g.ub); gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, b.tris, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.eb); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, b.edges, gl.STATIC_DRAW);
  gl.bindTexture(gl.TEXTURE_2D, g.tex); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, b.canvas);
  [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T].forEach(q => gl.texParameteri(gl.TEXTURE_2D, q, gl.CLAMP_TO_EDGE));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  p.g = g;
}
function skinAll(sol) {
  const geo = restView() ? null : sol.geo;
  for (const p of P.parts) {
    const b = p.built; if (!b) continue;
    const V = b.V, { list, W: Wd } = b.skin, nb = list.length, Ms = list.map(n => geo ? geo[n] : null), si = selBone ? list.indexOf(selBone) : -1;
    for (let i = 0; i < b.n; i++) {
      const vx = V[i*2], vy = V[i*2+1]; let x = 0, y = 0;
      if (!geo || !nb) { x = vx; y = vy; }
      else for (let k = 0; k < nb; k++) { const ww = Wd[i*nb + k]; if (!ww) continue; const m = Ms[k]; if (!m) { x += ww * vx; y += ww * vy; continue; } x += ww * (m[0]*vx + m[2]*vy + m[4]); y += ww * (m[1]*vx + m[3]*vy + m[5]); }
      b.pos[i*2] = x; b.pos[i*2+1] = y; b.heat[i] = si >= 0 ? Wd[i*nb + si] : 0;
    }
  }
}
function render(sol) {
  if (!gl || !P) return;
  const r = cv.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2), sc = Math.min(1, 4096 / Math.max(r.width * dpr, r.height * dpr, 1));
  const cw = Math.max(1, Math.round(r.width * dpr * sc)), ch = Math.max(1, Math.round(r.height * dpr * sc));
  if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
  gl.viewport(0, 0, cw, ch); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  skinAll(sol); gl.uniform2f(loc.sz, P.W, P.H);
  const heatOn = (vis.heat || step === 'weights') && selBone;
  for (const p of P.parts) {
    const b = p.built; if (!b || !p.visible || !p.g) continue; const g = p.g;
    gl.bindBuffer(gl.ARRAY_BUFFER, g.pb); gl.bufferData(gl.ARRAY_BUFFER, b.pos, gl.DYNAMIC_DRAW); gl.enableVertexAttribArray(loc.p); gl.vertexAttribPointer(loc.p, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, g.ub); gl.enableVertexAttribArray(loc.uv); gl.vertexAttribPointer(loc.uv, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, g.hb); gl.bufferData(gl.ARRAY_BUFFER, b.heat, gl.DYNAMIC_DRAW); gl.enableVertexAttribArray(loc.h); gl.vertexAttribPointer(loc.h, 1, gl.FLOAT, false, 0, 0);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, g.tex); gl.uniform1i(loc.tex, 0); gl.uniform1i(loc.mode, heatOn ? 1 : 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.ib); gl.drawElements(gl.TRIANGLES, b.tris.length, gl.UNSIGNED_INT, 0);
  }
  if (vis.mesh) for (const p of P.parts) {
    const b = p.built; if (!b || !p.visible || !p.g) continue; const g = p.g;
    gl.bindBuffer(gl.ARRAY_BUFFER, g.pb); gl.vertexAttribPointer(loc.p, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, g.hb); gl.vertexAttribPointer(loc.h, 1, gl.FLOAT, false, 0, 0);
    gl.uniform1i(loc.mode, 2); gl.uniform4f(loc.col, 1, 1, 1, 0.28);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.eb); gl.drawElements(gl.LINES, b.edges.length, gl.UNSIGNED_INT, 0);
    gl.uniform1i(loc.mode, 3); gl.uniform4f(loc.col, 1, 1, 1, heatOn ? 1 : 0); gl.uniform1f(loc.ps, Math.max(2, Math.min(7, 2.2 * dpr * view.z * sc)));
    gl.drawArrays(gl.POINTS, 0, b.n);
  }
}

// ================= layer overlay (image resolution) =================
const ov = $('ov'); let ovCtx = null, ovData = null;
function ovInit() { ov.width = P.W; ov.height = P.H; ovCtx = ov.getContext('2d'); ovData = ovCtx.createImageData(P.W, P.H); ovPaint(0, 0, P.W, P.H); }
function ovPaint(x0, y0, x1, y1) {
  if (!ovCtx || !P) return;
  x0 = Math.max(0, x0 | 0); y0 = Math.max(0, y0 | 0); x1 = Math.min(P.W, Math.ceil(x1)); y1 = Math.min(P.H, Math.ceil(y1)); if (x1 <= x0 || y1 <= y0) return;
  const d = ovData.data, A = opt.ovA / 100, show = step === 'layers', su = P.parts[selPart] && P.parts[selPart].under, sl = selPart + 1;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * P.W + x, l = P.labels[i], o = i * 4;
    if (!show) { d[o+3] = 0; continue; }
    if (su && su[i] && ((x + y) & 7) < 3) { d[o] = 120; d[o+1] = 240; d[o+2] = 255; d[o+3] = 235; continue; }
    const p = l && P.parts[l-1];
    if (p) { const c = p.color; d[o] = c[0]; d[o+1] = c[1]; d[o+2] = c[2]; d[o+3] = p.visible ? Math.round(255 * A * (l === sl ? 1.3 : 0.75)) : 0; }
    else if (P.img[o+3] > 8) { const k = ((x >> 3) + (y >> 3)) & 1; d[o] = d[o+1] = d[o+2] = k ? 255 : 90; d[o+3] = 130; }
    else d[o+3] = 0;
  }
  ovCtx.putImageData(ovData, 0, 0, x0, y0, x1 - x0, y1 - y0);
}

// ================= svg overlay =================
const svg = $('svg');
const el = (tag, at, par) => { const e = document.createElementNS(NS, tag); for (const k in at) e.setAttribute(k, at[k]); (par || svg).appendChild(e); return e; };
function sideHidden(side) { return side === 'R' ? opt.near : side === 'L' ? opt.far : opt.mid; }
let lastSol = null, raf = 0;
function draw() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; drawNow(); }); }
function drawNow() {
  if (!P) return;
  const sol = solve(); lastSol = sol; render(sol);
  svg.innerHTML = '';
  if (vis.skel || step !== 'layers') drawSkeleton(sol);
  if (drag && drag.addLine) { const [a, b, c, d] = drag.addLine; el('line', { x1: a, y1: b, x2: c, y2: d, stroke: '#fff', 'stroke-width': 3 / view.z, 'stroke-dasharray': `${7/view.z} ${5/view.z}`, 'pointer-events': 'none' }); el('circle', { cx: a, cy: b, r: 6 / view.z, fill: '#fff', 'pointer-events': 'none' }); }
  drawBrush(); updateHover();
}
function drawSkeleton(sol) {
  const Q = jointPos(sol), by = byName(), faint = step === 'layers' || (step === 'weights' && tool === 'wbrush'), sw = 1 / view.z;
  const rel = el('g', { 'pointer-events': 'none' }), lines = el('g', {}), dots = el('g', {});
  if (faint) { rel.setAttribute('opacity', .4); lines.setAttribute('opacity', .6); dots.setAttribute('opacity', .5); }
  if (step === 'layers') { lines.setAttribute('pointer-events', 'none'); dots.setAttribute('pointer-events', 'none'); }
  for (const b of P.bones) {
    if (b.parent && !b.connected && by[b.parent]) {
      const pb = by[b.parent], a = Q[b.head], c1 = Q[pb.head], c2 = Q[pb.tail], c = Math.hypot(a[0]-c1[0], a[1]-c1[1]) < Math.hypot(a[0]-c2[0], a[1]-c2[1]) ? c1 : c2;
      if (!sideHidden(b.side) && !hidden.has('b:' + b.name)) el('line', { x1: a[0], y1: a[1], x2: c[0], y2: c[1], stroke: COL[b.side], 'stroke-width': 2 * sw, 'stroke-dasharray': `${6*sw} ${5*sw}`, opacity: .7 }, rel);
    }
    if (sideHidden(b.side) || hidden.has('b:' + b.name)) continue;
    const a = Q[b.head], c = Q[b.tail], on = (hover && hover.k === 'b' && hover.n === b.name) || selBone === b.name;
    const dx = c[0]-a[0], dy = c[1]-a[1], L = Math.hypot(dx, dy) || 1, wv = Math.min(11 * sw, L * 0.12), nx = -dy / L * wv, ny = dx / L * wv;
    el('path', { d: `M${a[0]} ${a[1]}L${a[0]+dx*.15+nx} ${a[1]+dy*.15+ny}L${c[0]} ${c[1]}L${a[0]+dx*.15-nx} ${a[1]+dy*.15-ny}Z`,
      fill: COL[b.side], 'fill-opacity': on ? .8 : .42, stroke: selBone === b.name ? '#fff' : COL[b.side], 'stroke-width': (selBone === b.name ? 2.5 : 1.5) * sw, 'pointer-events': 'none' }, lines);
    el('line', { x1: a[0], y1: a[1], x2: c[0], y2: c[1], stroke: 'transparent', 'stroke-width': 22 * sw, 'data-k': 'b', 'data-n': b.name, style: 'cursor:pointer' }, lines);
  }
  for (const j in Q) {
    const side = sideOf(j); if (sideHidden(side) || hidden.has('j:' + j) || !P.bones.some(b => b.head === j || b.tail === j)) continue;
    const root = !tailOf[j], on = hover && hover.k === 'j' && hover.n === j;
    el('circle', { cx: Q[j][0], cy: Q[j][1], r: (on ? 11 : (root ? 9 : 7.5)) * sw, fill: root ? '#fff' : COL[side], stroke: root ? COL[side] : '#fff', 'stroke-width': (root ? 3.5 : 2.2) * sw, 'data-k': 'j', 'data-n': j, style: 'cursor:move' }, dots);
  }
}
function brushR() { return step === 'weights' ? opt.wR : opt.pR; }
function drawBrush() {
  if (!brush || !((step === 'layers' && tool !== 'pan') || (step === 'weights' && tool === 'wbrush'))) return;
  const r = brushR(), sub = brush.ctrl || tool === 'erase' || (step === 'weights' && opt.wMode === 'sub');
  el('circle', { cx: brush.x, cy: brush.y, r, fill: 'none', stroke: '#000', 'stroke-opacity': .5, 'stroke-width': 3 / view.z, 'pointer-events': 'none' });
  el('circle', { cx: brush.x, cy: brush.y, r, fill: 'none', stroke: sub ? '#8fbaff' : tool === 'behind' ? '#78f0ff' : '#fff', 'stroke-width': 1.5 / view.z, 'pointer-events': 'none' });
  const c = 5 / view.z; el('path', { d: `M${brush.x - c} ${brush.y}H${brush.x + c}M${brush.x} ${brush.y - c}V${brush.y + c}`, stroke: '#fff', 'stroke-width': 1.2 / view.z, 'pointer-events': 'none' });
}
function updateHover() {
  const t = drag && drag.t ? drag.t : hover, by = byName();
  const bn = t ? (t.k === 'b' ? t.n : (tailOf[t.n] || rootBoneOf(t.n))) : null;
  if (!bn || !by[bn]) { $('hov').textContent = ''; return; }
  const p = pose[bn] || {}; $('hov').textContent = `${bn}` + (!restView() && p.rotation ? ` · ${p.rotation.toFixed(0)}°` : '');
}

// ================= toasts, hints, dirty =================
function toast(msg, action, fn, ms = 4200) {
  const t = document.createElement('div'); t.className = 'toast'; t.innerHTML = `<span>${msg}</span>`;
  if (action) { const b = document.createElement('button'); b.textContent = action; b.onclick = () => { fn(); t.remove(); }; t.appendChild(b); }
  $('toasts').appendChild(t); setTimeout(() => t.remove(), ms); while ($('toasts').children.length > 3) $('toasts').firstChild.remove();
}
const HINTS = {
  paint: () => P.parts[selPart] ? `<b>Paint</b> over the art to put it on <b>${esc(P.parts[selPart].name)}</b>. Hold Ctrl to erase · [ ] size · the layer updates when you let go.` : '<b>Add a layer</b> on the right, then paint it.',
  erase: () => '<b>Erase</b> takes pixels out of the character (they disappear). Use it for leftover background.',
  behind: () => P.parts[selPart] ? `<b>Behind</b>: paint where <b>${esc(P.parts[selPart].name)}</b> continues hidden behind layers in front. Invisible until something moves. Ctrl removes.` : 'Select a layer first.',
  pan: () => '<b>Pan</b>: drag to move around. Anywhere: two-finger scroll pans, pinch or ⌘/Ctrl+scroll zooms, Space+drag pans with any tool.',
  select: () => step === 'weights' ? '<b>Pick bone</b>: click a bone to see and paint its weights.' : '<b>Select</b>: drag a joint onto the art · <b>Shift+drag</b> moves it with everything attached · arrows nudge · click a bone to edit it.',
  addbone: () => '<b>Add bone</b>: drag from a joint to grow a bone from it, or from empty space to start a new one.',
  wbrush: () => selBone ? `<b>Brush</b>: paint how strongly <b>${esc(selBone)}</b> pulls the art. Red = fully, blue = not at all. Ctrl removes.` : '<b>Pick a bone</b> first: click one on the canvas or in the list.',
  pose: () => '<b>Pose</b>: drag a joint to swing its bone; drag a bone to rotate it. Shift stretches · Alt flips an elbow/knee.',
};
function setHint() { $('hint').innerHTML = P ? (HINTS[tool] || (() => ''))() : 'Open an image or try the bunny to begin.'; }
function markDirty() { dirty = true; $('saved').textContent = 'Unsaved changes'; scheduleAutosave(); updateSteps(); }

// ================= undo / redo (each entry knows how to reverse itself) =================
function capState() { return { kind: 'state', s: JSON.stringify({ joints: P.joints, bones: P.bones, pose }) }; }
function capProject() { return { kind: 'project', labels: P.labels.slice(), img: null, sel: selPart,
  parts: P.parts.map(p => ({ ...p, bones: p.bones.slice(), under: p.under ? p.under.slice() : null, built: null, g: null, skinCopy: p.built ? { list: p.built.skin.list.slice(), W: p.built.skin.W.slice(), keys: p.built.keys } : null })) }; }
function capWeights(ps) { return { kind: 'w', parts: ps.map(p => ({ p, list: p.built.skin.list.slice(), W: p.built.skin.W.slice(), painted: p.painted })) }; }
function record(e) { undoS.push(e); if (undoS.length > 100) undoS.shift(); let np = 0; for (let i = undoS.length - 1; i >= 0; i--) if (undoS[i].kind === 'project' && ++np > 8) undoS.splice(i, 1); redoS = []; syncUndo(); markDirty(); }
function syncUndo() { $('undoB').disabled = !undoS.length; $('redoB').disabled = !redoS.length; }
function apply(u) {                       // restores u, returns the entry that would undo this restore
  if (u.kind === 'w') { const inv = capWeights(u.parts.map(x => x.p).filter(p => p.built)); u.parts.forEach(x => { if (x.p.built) { x.p.built.skin = { list: x.list, W: x.W }; x.p.painted = x.painted; } }); return inv; }
  if (u.kind === 'stroke') {
    const inv = { ...u, lab: new Map(), alp: u.alp ? new Map() : null, und: u.und ? new Map() : null };
    u.lab.forEach((v, i) => { inv.lab.set(i, P.labels[i]); P.labels[i] = v; });
    if (u.alp) u.alp.forEach((v, i) => { inv.alp.set(i, P.img[i*4+3]); P.img[i*4+3] = v; });
    if (u.und && u.part) { if (!u.part.under) u.part.under = new Uint8Array(P.W * P.H); u.und.forEach((v, i) => { inv.und.set(i, u.part.under[i]); u.part.under[i] = v; }); }
    rebuildAfter(u.affected, u.rect); ovPaint(u.rect[0], u.rect[1], u.rect[2], u.rect[3]); return inv;
  }
  if (u.kind === 'project') {
    const inv = capProject(); P.parts.forEach(freeGL); P.labels = u.labels; P.parts = u.parts.map(q => { const p = { ...q }; delete p.skinCopy; return p; }); selPart = Math.min(u.sel, P.parts.length - 1);
    buildAll(); P.parts.forEach((p, k) => { const sc = u.parts[k].skinCopy; if (p.built && sc && p.painted && sc.keys.length === p.built.keys.length) p.built.skin = { list: sc.list, W: sc.W }; });
    ovPaint(0, 0, P.W, P.H); return inv;
  }
  const inv = capState(), s = JSON.parse(u.s), moved = JSON.stringify(s.joints) !== JSON.stringify(P.joints) || JSON.stringify(s.bones) !== JSON.stringify(P.bones);
  P.joints = s.joints; P.bones = s.bones; pose = s.pose; indexJoints(); if (moved) refreshBinding(); if (selBone && !byName()[selBone]) selBone = null;
  return inv;
}
function doUndo() { if (!undoS.length) return; redoS.push(apply(undoS.pop())); syncUndo(); markDirty(); renderPanel(); draw(); }
function doRedo() { if (!redoS.length) return; undoS.push(apply(redoS.pop())); syncUndo(); markDirty(); renderPanel(); draw(); }

// ================= layer painting =================
function layerDab(x, y) {
  const r = opt.pR, W = P.W, H = P.H, lab = selPart + 1, p = P.parts[selPart];
  let t = tool; if (stroke.ctrl) t = t === 'behind' ? 'unbehind' : 'erase';
  if (t !== 'erase' && !p) return;
  const smart = opt.smart && (t === 'paint' || t === 'erase'), tol = opt.tol;
  const cx = Math.round(x), cy = Math.round(y);
  if (smart && !stroke.c0) { const ci = (Math.min(H-1, Math.max(0, cy)) * W + Math.min(W-1, Math.max(0, cx))) * 4; stroke.c0 = [P.img[ci], P.img[ci+1], P.img[ci+2]]; }
  const c0 = stroke.c0;
  if ((t === 'behind' || t === 'unbehind') && !p.under) p.under = new Uint8Array(W * H);
  for (let yy = Math.max(0, cy - r); yy <= Math.min(H - 1, cy + r); yy++) for (let xx = Math.max(0, cx - r); xx <= Math.min(W - 1, cx + r); xx++) {
    const dx = xx - x, dy = yy - y; if (dx*dx + dy*dy > r*r) continue; const i = yy * W + xx;
    if (t === 'behind' || t === 'unbehind') { const v = t === 'behind' ? 1 : 0; if (p.under[i] !== v) { if (!stroke.und.has(i)) stroke.und.set(i, p.under[i]); p.under[i] = v; } continue; }
    if (P.img[i*4+3] <= 8) continue;
    if (smart) { const o = i * 4; if ((Math.abs(P.img[o] - c0[0]) + Math.abs(P.img[o+1] - c0[1]) + Math.abs(P.img[o+2] - c0[2])) / 3 > tol) continue; }
    const nv = t === 'erase' ? 0 : lab, o_ = P.labels[i]; if (o_ === nv) continue;
    if (!stroke.lab.has(i)) stroke.lab.set(i, o_); if (o_) stroke.affected.add(o_ - 1); P.labels[i] = nv;
  }
  if (t !== 'erase') stroke.affected.add(selPart);
  const R_ = r + 2; stroke.rect = [Math.min(stroke.rect[0], x - R_), Math.min(stroke.rect[1], y - R_), Math.max(stroke.rect[2], x + R_), Math.max(stroke.rect[3], y + R_)];
  ovPaint(x - R_, y - R_, x + R_, y + R_);
}
function rebuildAfter(affected, rect) {
  const set = new Set(affected), maxK = Math.max(-1, ...affected);
  P.parts.forEach((p, k) => { if (set.has(k) || k >= maxK || !p.built) return; const [x, y, w, h] = p.built.rect; if (x < rect[2] && x + w > rect[0] && y < rect[3] && y + h > rect[1]) set.add(k); });
  buildAll([...set].sort((a, b) => a - b));
}
function removeBackground() {
  const W = P.W, H = P.H, tol = opt.bgTol, img = P.img; let r = 0, g = 0, b = 0, n = 0;
  const add = i => { const o = i * 4; r += img[o]; g += img[o+1]; b += img[o+2]; n++; };
  for (let x = 0; x < W; x++) { add(x); add((H - 1) * W + x); } for (let y = 0; y < H; y++) { add(y * W); add(y * W + W - 1); } r /= n; g /= n; b /= n;
  const seen = new Uint8Array(W * H), st = [], close = i => { const o = i * 4; return img[o+3] <= 8 || (Math.abs(img[o]-r) + Math.abs(img[o+1]-g) + Math.abs(img[o+2]-b)) / 3 <= tol; };
  for (let x = 0; x < W; x++) st.push(x, (H - 1) * W + x); for (let y = 0; y < H; y++) st.push(y * W, y * W + W - 1);
  const lab = new Map(), alp = new Map(); let cnt = 0;
  while (st.length) { const i = st.pop(); if (seen[i] || !close(i)) continue; seen[i] = 1;
    if (P.labels[i]) { lab.set(i, P.labels[i]); P.labels[i] = 0; } if (img[i*4+3]) { alp.set(i, img[i*4+3]); img[i*4+3] = 0; cnt++; }
    const x = i % W, y = (i / W) | 0; if (x > 0) st.push(i - 1); if (x < W - 1) st.push(i + 1); if (y > 0) st.push(i - W); if (y < H - 1) st.push(i + W); }
  if (!cnt) { toast('Nothing matched the edge colour. Raise “Match” and try again.'); return; }
  record({ kind: 'stroke', lab, alp, und: null, part: null, affected: P.parts.map((_, k) => k), rect: [0, 0, W, H] });
  buildAll(); ovPaint(0, 0, W, H); renderPanel(); draw();
  toast(`Removed ${cnt.toLocaleString()} background pixels.`, 'Undo', doUndo);
}

// ================= weight painting =================
function ptInTri(q, ax, ay, bx, by_, cx, cy) { const s1 = (bx-ax)*(q[1]-ay) - (by_-ay)*(q[0]-ax), s2 = (cx-bx)*(q[1]-by_) - (cy-by_)*(q[0]-bx), s3 = (ax-cx)*(q[1]-cy) - (ay-cy)*(q[0]-cx); return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0); }
function partAt(x, y) {
  for (let k = P.parts.length - 1; k >= 0; k--) { const p = P.parts[k], b = p.built; if (!b || !p.visible) continue; const Q = b.pos, Tr = b.tris, q = [x, y];
    for (let t = 0; t < Tr.length; t += 3) { const a = Tr[t], c = Tr[t+1], d = Tr[t+2]; if (ptInTri(q, Q[a*2], Q[a*2+1], Q[c*2], Q[c*2+1], Q[d*2], Q[d*2+1])) return p; } }
  return null;
}
function colOf(b, bn) { let k = b.skin.list.indexOf(bn); if (k >= 0) return k;
  const { list, W: Wo } = b.skin, nb = list.length, Wn = new Float32Array(b.n * (nb + 1)); for (let i = 0; i < b.n; i++) for (let j = 0; j < nb; j++) Wn[i * (nb + 1) + j] = Wo[i * nb + j];
  b.skin = { list: list.concat([bn]), W: Wn }; return nb; }
function fallbackBone(p, i, bn) { const { list, W: Wa } = p.built.auto, nb = list.length; let best = null, bw = -1;
  for (let k = 0; k < nb; k++) if (list[k] !== bn && Wa[i * nb + k] > bw) { bw = Wa[i * nb + k]; best = list[k]; } return best || p.parentInfluence || p.bones.find(x => x !== bn) || null; }
function setW(p, i, k, nw) {
  const b = p.built; let { list, W: Wd } = b.skin, nb = list.length, o = 0; nw = Math.max(0, Math.min(1, nw));
  for (let j = 0; j < nb; j++) if (j !== k) o += Wd[i * nb + j];
  if (o > 1e-6) { const f = (1 - nw) / o; for (let j = 0; j < nb; j++) if (j !== k) Wd[i * nb + j] *= f; }
  else if (nw < 1 - 1e-6) { const fb = fallbackBone(p, i, list[k]); if (!fb) nw = 1; else { const kf = colOf(b, fb); ({ list, W: Wd } = b.skin); nb = list.length; Wd[i * nb + kf] = 1 - nw; } }
  Wd[i * nb + k] = nw;
}
function wDab(x, y) {
  if (!selBone || !wpaint || !wpaint.parts.length) return;
  const r = opt.wR, st = opt.wS / 100, t = wpaint.sub ? 'sub' : opt.wMode;
  for (const p of wpaint.parts) {
    const b = p.built, k = colOf(b, selBone), Q = b.pos; let hit = false;
    for (let i = 0; i < b.n; i++) {
      const dx = Q[i*2] - x, dy = Q[i*2+1] - y, d2 = dx*dx + dy*dy; if (d2 >= r*r) continue;
      let f = 1 - Math.sqrt(d2) / r; f = f * f * (3 - 2 * f);
      const { list, W: Wd } = b.skin, nb = list.length, w = Wd[i * nb + k]; let nw = w;
      if (t === 'add') nw = w + st * f * 0.25; else if (t === 'sub') nw = w - st * f * 0.25; else if (t === 'set') nw = w + (st - w) * Math.min(1, f * 0.6);
      else { const nn = b.nbr[i]; if (!nn.length) continue; let a = 0; for (const j of nn) a += Wd[j * nb + k]; a /= nn.length; nw = w + (a - w) * Math.min(1, f * (0.3 + st)); }
      if (Math.abs(nw - w) > 1e-5) { setW(p, i, k, nw); hit = true; }
    }
    if (hit) p.painted = true;
  }
}
function wBegin(x, y) {
  if (!selBone) { toast('Pick a bone first: click it on the canvas or in the list.'); return false; }
  const ps = opt.wTarget === 'all' ? P.parts.filter(p => p.visible && p.built) : [partAt(x, y)].filter(Boolean);
  if (!ps.length) { toast('There is no visible layer under the brush.'); return false; }
  record(capWeights(ps)); wpaint.parts = ps; wpaint.last = [x, y]; wDab(x, y); return true;
}
function strokeTo(st, x, y, r, fn) { const [lx, ly] = st.last, d = Math.hypot(x - lx, y - ly), step_ = Math.max(1.5, r * 0.2); if (d < step_) return;
  const n = Math.floor(d / step_); for (let s = 1; s <= n; s++) fn(lx + (x - lx) * s / n, ly + (y - ly) * s / n); st.last = [x, y]; }

// ================= IK =================
function ikChainFor(t) {
  const by = byName(), childAt = (mid, j) => (P.bones.find(x => x.parent === mid && x.head === j) || {}).name || null;
  if (t.k === 'j') { const bn = tailOf[t.n], b = by[bn]; if (b && b.ik && b.parent && by[b.parent]) return { upper: b.parent, mid: bn, paw: childAt(bn, t.n), eff: t.n }; return null; }
  const b = by[t.n], pb = b && by[b.parent]; if (pb && pb.ik && pb.parent && by[pb.parent] && b.head === pb.tail) return { upper: pb.parent, mid: pb.name, paw: b.name, eff: b.head };
  return null;
}
function setP(bn, k, v) { pose[bn] = pose[bn] || {}; pose[bn][k] = v; }
function solveIK(ch, target, ang0paw, flip) {
  const by = byName(); let sol = solve(), Q = jointPos(sol);
  const A = Q[by[ch.upper].head], B = Q[by[ch.mid].head], C = Q[ch.eff], a = Math.hypot(B[0]-A[0], B[1]-A[1]), b = Math.hypot(C[0]-B[0], C[1]-B[1]);
  let dx = target[0]-A[0], dy = target[1]-A[1], d = Math.hypot(dx, dy); const dmin = Math.abs(a-b) + 0.5, dmax = a + b - 0.01;
  if (d < 1e-6) { dx = C[0]-A[0]; dy = C[1]-A[1]; d = Math.hypot(dx, dy) || 1; }
  const dc = Math.max(dmin, Math.min(dmax, d)), T2 = [A[0]+dx/d*dc, A[1]+dy/d*dc], cr = (p, q, r) => (q[0]-p[0])*(r[1]-p[1]) - (q[1]-p[1])*(r[0]-p[0]);
  let c = cr(A, B, C);
  if (Math.abs(c) < 0.2 * a * b) { const J = P.joints, A0 = J[by[ch.upper].head], B0 = J[by[ch.mid].head], C0 = J[ch.eff], c0 = cr(A0, B0, C0), ab0 = Math.hypot(B0[0]-A0[0], B0[1]-A0[1]) * Math.hypot(C0[0]-B0[0], C0[1]-B0[1]); c = Math.abs(c0) > 0.02 * ab0 ? c0 : 1; }
  if (flip) c = -c;
  const sgn = c > 0 ? -1 : 1, alpha = Math.acos(Math.max(-1, Math.min(1, (a*a + dc*dc - b*b) / (2*a*dc)))) * 180 / Math.PI;
  setP(ch.upper, 'rotation', ((pose[ch.upper] || {}).rotation || 0) + wrap(ang(A, T2) + sgn * alpha - ang(A, B)));
  sol = solve(); Q = jointPos(sol); const B2 = Q[by[ch.mid].head], C2 = Q[ch.eff];
  setP(ch.mid, 'rotation', ((pose[ch.mid] || {}).rotation || 0) + wrap(ang(B2, T2) - ang(B2, C2)));
  if (ch.paw && ang0paw != null) { sol = solve(); Q = jointPos(sol); const pb = by[ch.paw]; setP(ch.paw, 'rotation', ((pose[ch.paw] || {}).rotation || 0) + wrap(ang0paw - ang(Q[pb.head], Q[pb.tail]))); }
  return d > dmax + 0.5;
}

// ================= skeleton authoring =================
function uniq(prefix, taken) { let i = 1; while (taken(prefix + String(i).padStart(3, '0'))) i++; return prefix + String(i).padStart(3, '0'); }
function isAncestor(a, b) { const by = byName(); for (let n = b, i = 0; n && i < 500; n = by[n] && by[n].parent, i++) if (n === a) return true; return false; }
function addBone(start, end, fromJoint) {
  record(capState()); const by = byName(); let head = fromJoint, parent = null;
  if (head) { if (tailOf[head]) parent = tailOf[head]; else { const hb = P.bones.find(b => b.head === head); parent = hb ? hb.name : null; } }
  else { head = uniq('joint.', n => n in P.joints); P.joints[head] = start; parent = selBone && by[selBone] ? selBone : null; }
  const tail = uniq('joint.', n => n in P.joints); P.joints[tail] = end;
  const name = uniq('bone.', n => !!by[n]), side = parent ? by[parent].side : 'C';
  P.bones.push({ name, parent, head, tail, side, ik: false });
  indexJoints(); selBone = name; refreshBinding(); renderPanel(); draw();
  toast(`Added <b>${name}</b>. Give it a name on the right.`, 'Undo', doUndo);
}
function deleteBone(bn) {
  const by = byName(), b = by[bn]; if (!b) return; record(capState());
  P.bones.forEach(x => { if (x.parent === bn) x.parent = b.parent; }); P.bones = P.bones.filter(x => x.name !== bn);
  for (const j of [b.head, b.tail]) if (!P.bones.some(x => x.head === j || x.tail === j)) delete P.joints[j];
  P.parts.forEach(p => { p.bones = p.bones.filter(x => x !== bn); if (p.parentInfluence === bn) p.parentInfluence = b.parent; if (p.built) { const k = p.built.skin.list.indexOf(bn); if (k >= 0) dropColumn(p, k); } });
  delete pose[bn]; selBone = null; indexJoints(); refreshBinding(); renderPanel(); draw();
  toast(`Deleted <b>${esc(bn)}</b>.`, 'Undo', doUndo);
}
function dropColumn(p, k) { const b = p.built, { list, W: Wo } = b.skin, nb = list.length, Wn = new Float32Array(b.n * Math.max(1, nb - 1));
  for (let i = 0; i < b.n; i++) { let t = 0; for (let j = 0, q = 0; j < nb; j++) { if (j === k) continue; Wn[i*(nb-1)+q] = Wo[i*nb+j]; t += Wo[i*nb+j]; q++; } if (t > 1e-6) for (let q = 0; q < nb - 1; q++) Wn[i*(nb-1)+q] /= t; else if (nb > 1) Wn[i*(nb-1)] = 1; }
  b.skin = { list: list.filter((_, j) => j !== k), W: Wn }; }
function renameBone(oldN, newN) {
  if (!newN || newN === oldN) return false; if (byName()[newN]) { toast(`There's already a bone called ${esc(newN)}.`); return false; }
  record(capState());
  P.bones.forEach(b => { if (b.name === oldN) b.name = newN; if (b.parent === oldN) b.parent = newN; });
  P.parts.forEach(p => { p.bones = p.bones.map(x => x === oldN ? newN : x); if (p.parentInfluence === oldN) p.parentInfluence = newN;
    if (p.built) { p.built.skin.list = p.built.skin.list.map(x => x === oldN ? newN : x); p.built.auto.list = p.built.auto.list.map(x => x === oldN ? newN : x); } });
  if (pose[oldN]) { pose[newN] = pose[oldN]; delete pose[oldN]; } if (hidden.delete('b:' + oldN)) hidden.add('b:' + newN); if (selBone === oldN) selBone = newN;
  const s = sideOf(newN); if (s !== 'C') byName()[newN].side = s; return true;
}


// ================= skeleton templates =================
// joint positions are fractions of the character's bounding box (x: left→right, y: top→bottom), standing, facing screen-right
const TJ = { pelvis: [.50, .62], waist: [.50, .52], chest_j: [.50, .41], neck_base: [.51, .33], head_base: [.52, .29], crown: [.55, .06],
  shoulder_R: [.41, .35], elbow_R: [.37, .46], wrist_R: [.35, .56], fingertips_R: [.34, .62], shoulder_L: [.61, .35], elbow_L: [.65, .46], wrist_L: [.67, .56], fingertips_L: [.68, .62],
  hip_R: [.45, .64], knee_R: [.44, .80], ankle_R: [.43, .94], toe_R: [.51, .98], hip_L: [.56, .64], knee_L: [.57, .80], ankle_L: [.57, .94], toe_L: [.65, .98],
  ear_root_R: [.48, .10], ear_mid_R: [.42, .03], ear_tip_R: [.37, .00], ear_root_L: [.57, .10], ear_mid_L: [.61, .03], ear_tip_L: [.65, .00],
  tail_base: [.40, .64], tail_mid: [.32, .66], tail_tip: [.25, .64] };
const TB = [['hips', null, 'pelvis', 'waist'], ['spine', 'hips', 'waist', 'chest_j'], ['chest', 'spine', 'chest_j', 'neck_base'], ['neck', 'chest', 'neck_base', 'head_base'], ['head', 'neck', 'head_base', 'crown'],
  ...['R', 'L'].flatMap(s => [[`shoulder.${s}`, 'chest', 'neck_base', `shoulder_${s}`], [`upper_arm.${s}`, `shoulder.${s}`, `shoulder_${s}`, `elbow_${s}`], [`forearm.${s}`, `upper_arm.${s}`, `elbow_${s}`, `wrist_${s}`, 1], [`hand.${s}`, `forearm.${s}`, `wrist_${s}`, `fingertips_${s}`],
    [`thigh.${s}`, 'hips', `hip_${s}`, `knee_${s}`], [`shin.${s}`, `thigh.${s}`, `knee_${s}`, `ankle_${s}`, 1], [`foot.${s}`, `shin.${s}`, `ankle_${s}`, `toe_${s}`]])];
const TEARS = ['R', 'L'].flatMap(s => [[`ear.01.${s}`, 'head', `ear_root_${s}`, `ear_mid_${s}`], [`ear.02.${s}`, `ear.01.${s}`, `ear_mid_${s}`, `ear_tip_${s}`]]);
const TTAIL = [['tail.01', 'hips', 'tail_base', 'tail_mid'], ['tail.02', 'tail.01', 'tail_mid', 'tail_tip']];
function charBox() {
  let x0 = P.W, y0 = P.H, x1 = -1, y1 = -1;
  for (let y = 0; y < P.H; y++) { const o = y * P.W; for (let x = 0; x < P.W; x++) if (P.labels[o + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
  return x1 < 0 ? [0, 0, P.W, P.H] : [x0, y0, x1 - x0 + 1, y1 - y0 + 1];
}
function addTemplate(ears, tail) {
  if (P.bones.length && !confirm('Replace the current skeleton with the template? (Undo brings it back.)')) return;
  record(capState());
  let [bx, by_, bw, bh] = charBox();
  if (ears) { const head = bh * 0.3; by_ += head; bh -= head; }                  // tall ears: keep the body in the lower part of the box
  const used = new Set(TB.flatMap(b => [b[2], b[3]]).concat(ears ? TEARS.flatMap(b => [b[2], b[3]]) : [], tail ? TTAIL.flatMap(b => [b[2], b[3]]) : []));
  P.joints = {}; const earBox = ears ? [bx, by_ - bh * 0.43, bw, bh] : null;
  used.forEach(j => { const [fx, fy] = TJ[j]; if (j.startsWith('ear_') && earBox) P.joints[j] = [bx + fx * bw, earBox[1] + fy * (bh * 0.43) / 0.12 * 0.12 + fy * 0]; else P.joints[j] = [bx + fx * bw, by_ + fy * bh]; });
  if (ears) for (const s of ['R', 'L']) { const top = by_ - bh * 0.43, base = P.joints.crown; P.joints[`ear_root_${s}`] = [bx + TJ[`ear_root_${s}`][0] * bw, by_ + 0.10 * bh];
    P.joints[`ear_mid_${s}`] = [bx + TJ[`ear_mid_${s}`][0] * bw, (by_ + top) / 2]; P.joints[`ear_tip_${s}`] = [bx + TJ[`ear_tip_${s}`][0] * bw, top + bh * 0.03]; }
  P.bones = TB.concat(ears ? TEARS : [], tail ? TTAIL : []).map(([name, parent, head, tail_, ik]) => ({ name, parent, head, tail: tail_, side: sideOf(name), ik: !!ik }));
  pose = {}; selBone = null; selJoint = null; indexJoints(); refreshBinding(); renderPanel(); renderCtx(); draw();
  setTool('select');
  toast('Template added. Drag each joint onto the art. <b>Shift+drag</b> moves a joint with everything attached (hips = whole skeleton).', 'Undo', doUndo, 9000);
}

// ================= layers: add / delete / reorder =================
function newPart(name, k) { return { name, color: PAL[k % PAL.length], visible: true, bonesAuto: true, bones: [], parentInfluence: null, underRadius: 12, under: null, painted: false, built: null, g: null }; }
function addLayer() { record(capProject()); const k = P.parts.length; P.parts.push(newPart(uniq('layer ', n => P.parts.some(p => p.name === n)).replace('layer 0', 'layer ').replace('layer 0', 'layer '), k)); selPart = k; setTool('paint'); ovPaint(0, 0, P.W, P.H); renderPanel(); draw();
  toast('New layer on top. Paint over the art to fill it.'); }
function deleteLayer(k) {
  if (!P.parts[k]) return; const name = P.parts[k].name; record(capProject()); const lab = k + 1; freeGL(P.parts[k]);
  for (let i = 0; i < P.labels.length; i++) { const l = P.labels[i]; if (l === lab) P.labels[i] = 0; else if (l > lab) P.labels[i] = l - 1; }
  P.parts.splice(k, 1); selPart = Math.max(0, Math.min(k, P.parts.length - 1)); buildAll(); ovPaint(0, 0, P.W, P.H); renderPanel(); draw();
  toast(`Deleted layer <b>${esc(name)}</b>. Its art is unassigned (checkered) until you paint it into another layer.`, 'Undo', doUndo, 6000);
}
function moveLayer(from, to) {
  if (from === to || to < 0 || to >= P.parts.length) return; record(capProject());
  const order = P.parts.map((_, i) => i); order.splice(to, 0, order.splice(from, 1)[0]);       // order[new] = old
  const lut = new Uint8Array(256); order.forEach((old, nw) => lut[old + 1] = nw + 1);
  for (let i = 0; i < P.labels.length; i++) P.labels[i] = lut[P.labels[i]];
  const sel = P.parts[selPart]; P.parts = order.map(o => P.parts[o]); selPart = P.parts.indexOf(sel);
  buildAll(); ovPaint(0, 0, P.W, P.H); renderPanel(); draw();
}

// ================= tools, steps =================
function renderRail() {
  const r = $('rail'); r.innerHTML = '';
  for (const t of TOOLS[step]) {
    if (t === '|') { r.appendChild(document.createElement('hr')); continue; }
    const [id, icon, label, key] = t, b = document.createElement('button'); b.className = 'tool'; b.setAttribute('aria-pressed', tool === id);
    b.title = `${label} (${key})`; b.innerHTML = `${ic(icon)}<span>${label}</span><kbd>${key}</kbd>`; b.onclick = () => setTool(id); r.appendChild(b);
  }
}
function baseCursor() { return spaceDown || tool === 'pan' ? 'grab' : (step === 'layers' || (step === 'weights' && tool === 'wbrush')) ? 'none' : tool === 'addbone' ? 'crosshair' : ''; }
function setCursor() { $('view').style.cursor = baseCursor(); $('stage').style.cursor = spaceDown || tool === 'pan' ? 'grab' : ''; }
function setTool(t) { if (!TOOLS[step].some(x => x[0] === t)) return; tool = t; renderRail(); renderCtx(); setHint(); setCursor(); draw(); }
function setStep(s) {
  if (!P) return; step = s;
  const sk = $('vSkel'), always = s !== 'layers'; sk.disabled = always; sk.setAttribute('aria-pressed', always || vis.skel); sk.title = always ? 'The skeleton is always shown in this step' : 'Show skeleton (K)'; document.querySelectorAll('.step').forEach(b => b.setAttribute('aria-selected', b.dataset.step === s));
  tool = s === 'skeleton' && !P.bones.length ? 'addbone' : DEF_TOOL[s]; brush = null; setCursor(); renderRail(); renderCtx(); renderPanel(); setHint(); ovPaint(0, 0, P.W, P.H); draw();
}
function updateSteps() {
  if (!P) return; const done = { layers: P.parts.filter(p => p.built).length > 1, skeleton: P.bones.length > 0, weights: P.parts.some(p => p.painted), pose: Object.keys(pose).length > 0 };
  document.querySelectorAll('.step').forEach(b => b.classList.toggle('done', !!done[b.dataset.step] && b.dataset.step !== step));
}

// ---------- floating tool options ----------
const range = (id, label, min, max, val, fmt = v => v) => `<label class="f" for="${id}"><span>${label}</span><input type="range" id="${id}" min="${min}" max="${max}" value="${val}"><output id="${id}o">${fmt(val)}</output></label>`;
const tog = (id, label, on) => `<label class="toggle"><span>${label}</span><input type="checkbox" id="${id}" ${on ? 'checked' : ''}></label>`;
function layerPicker() { return `<label class="lbl" for="cLayer" style="margin:0">Layer</label><select id="cLayer">${P.parts.map((p, k) => `<option value="${k}" ${k === selPart ? 'selected' : ''}>${esc(p.name)}</option>`).slice().reverse().join('')}</select>`; }
function bonePicker() { return `<label class="lbl" for="cBone" style="margin:0">Bone</label><select id="cBone"><option value="">Choose a bone…</option>${boneOrder().map(([b, d]) => `<option ${b.name === selBone ? 'selected' : ''} value="${esc(b.name)}">${' '.repeat(Math.min(d, 6))}${esc(b.name)}</option>`).join('')}</select>`; }
function renderCtx() {
  const box = $('ctx'); if (!P) { box.hidden = true; return; } box.hidden = false;
  const T_ = TOOLS[step].find(x => x[0] === tool); $('ctxTitle').innerHTML = `${ic(T_[1])}${T_[2]}`;
  let h = '';
  if (tool === 'paint') h = `<p class="what">Puts the art under the brush on this layer.</p>${layerPicker()}${range('oR', 'Size', 2, 150, opt.pR)}${tog('oSmart', 'Stop at colour edges', opt.smart)}${opt.smart ? range('oTol', 'Match', 4, 120, opt.tol) : ''}${range('oOv', 'Overlay', 0, 90, opt.ovA, v => v + '%')}`;
  else if (tool === 'erase') h = `<p class="what">Removes art from the character entirely, e.g. leftover background.</p>${range('oR', 'Size', 2, 150, opt.pR)}${tog('oSmart', 'Stop at colour edges', opt.smart)}${opt.smart ? range('oTol', 'Match', 4, 120, opt.tol) : ''}
    <div class="callout"><b>Solid background?</b> Remove everything that matches the image's edge colour in one go.</div>${range('oBg', 'Match', 4, 120, opt.bgTol)}<button class="btn sm wide" id="oRmBg">${ic('wand')}Remove background</button>`;
  else if (tool === 'behind') { const p = P.parts[selPart]; h = `<p class="what">Marks where this layer carries on <i>behind</i> the layers in front of it (cyan stripes). Nothing changes now; it fills the gap when things move.</p>${layerPicker()}${range('oR', 'Size', 2, 150, opt.pR)}${p ? range('oUR', 'Auto reach', 0, 80, p.underRadius) : ''}<p class="what">Auto reach: how far it tucks behind its neighbours on its own (px).</p>`; }
  else if (tool === 'pan') h = `<p class="what">Drag to move the view. With any tool: two-finger scroll (or the mouse wheel) pans, pinch or <kbd>⌘</kbd>/<kbd>Ctrl</kbd>+scroll zooms, and <kbd>Space</kbd>+drag pans.</p>`;
  else if (tool === 'select' && step === 'skeleton') h = `<p class="what">Drag a joint (circle) to where the art bends. Hold <kbd>Shift</kbd> to move it <b>with everything attached</b>: drag the hips to move the whole skeleton, a shoulder to move the whole arm. Arrow keys nudge.</p>${P.bones.length ? '' : `<button class="btn sm wide" id="oTmpl">${ic('skel')}Start from a humanoid template</button>`}`;
  else if (tool === 'select') h = `<p class="what">Click any bone to show its weights: red follows it fully, blue ignores it.</p>${bonePicker()}`;
  else if (tool === 'addbone') { const by = byName(); h = `<p class="what">Drag from a joint to grow a bone out of it, or from empty space to start a new chain.</p><div class="callout">New chains attach to: <b>${selBone && by[selBone] ? esc(selBone) : 'nothing (a new root)'}</b>. Select a bone first to attach to it.</div>${P.bones.length ? '' : `<button class="btn sm wide" id="oTmpl">${ic('skel')}Or start from a humanoid template</button>`}`; }
  else if (tool === 'wbrush') h = `${bonePicker()}<div class="seg" style="--n:4" role="group" aria-label="Brush mode">${[['add', 'Add'], ['sub', 'Remove'], ['smooth', 'Smooth'], ['set', 'Set']].map(([m, l]) => `<button data-wm="${m}" aria-pressed="${opt.wMode === m}">${l}</button>`).join('')}</div>
    <p class="what">${{ add: 'Makes the art follow this bone more.', sub: 'Makes the art follow this bone less.', smooth: 'Blends harsh edges between bones.', set: 'Paints exactly the strength below.' }[opt.wMode]}</p>
    ${range('oWR', 'Size', 4, 200, opt.wR)}${range('oWS', opt.wMode === 'set' ? 'Value' : 'Strength', 1, 100, opt.wS, v => (v / 100).toFixed(2))}
    <label class="lbl" for="oWT" style="margin:0">Paint on</label><select id="oWT"><option value="auto" ${opt.wTarget === 'auto' ? 'selected' : ''}>The top layer under the brush</option><option value="all" ${opt.wTarget === 'all' ? 'selected' : ''}>All visible layers</option></select>
    <div><div class="legend"></div><div><span>ignores</span><span>follows fully</span></div></div>`;
  else if (tool === 'pose') h = `${tog('oIK', 'Limbs bend like limbs (IK)', opt.ik)}<p class="what">With this on, drag a hand or foot and the elbow or knee bends to reach. Drag a fingertip or toe to turn it. Hold <kbd>Alt</kbd> to flip the bend.</p><button class="btn sm wide" id="oReset">Reset pose</button>`;
  $('ctxBody').innerHTML = h;
  const on = (id, ev, fn) => { const e = $(id); if (e) e[ev] = fn; };
  const rng = (id, key, fmt = v => v, after) => on(id, 'oninput', () => { opt[key] = +$(id).value; $(id + 'o').textContent = fmt(opt[key]); if (after) after(); draw(); });
  rng('oR', 'pR'); rng('oTol', 'tol'); rng('oBg', 'bgTol'); rng('oWR', 'wR'); rng('oWS', 'wS', v => (v / 100).toFixed(2)); rng('oOv', 'ovA', v => v + '%', () => ovPaint(0, 0, P.W, P.H));
  on('oSmart', 'onchange', () => { opt.smart = $('oSmart').checked; renderCtx(); });
  on('oRmBg', 'onclick', removeBackground);
  on('oTmpl', 'onclick', () => addTemplate(false, false));
  on('cLayer', 'onchange', () => { selPart = +$('cLayer').value; ovPaint(0, 0, P.W, P.H); renderPanel(); setHint(); draw(); });
  on('cBone', 'onchange', () => { selBone = $('cBone').value || null; renderPanel(); setHint(); draw(); });
  on('oUR', 'oninput', () => { $('oURo').textContent = $('oUR').value; });
  on('oUR', 'onchange', () => { const p = P.parts[selPart]; if (!p) return; record(capProject()); p.underRadius = +$('oUR').value; rebuildAfter([selPart], [0, 0, P.W, P.H]); renderPanel(); draw(); });
  on('oWT', 'onchange', () => { opt.wTarget = $('oWT').value; });
  on('oIK', 'onchange', () => { opt.ik = $('oIK').checked; });
  on('oReset', 'onclick', () => { record(capState()); pose = {}; draw(); renderPanel(); });
  box.querySelectorAll('[data-wm]').forEach(b => b.onclick = () => { opt.wMode = b.dataset.wm; renderCtx(); draw(); });
  setHint();
}
(() => {   // drag the tool box by its header
  const box = $('ctx'), head = $('ctxHead'); let d = null;
  head.addEventListener('pointerdown', e => { if (e.target.closest('button')) return; const r = box.getBoundingClientRect(), s = $('stage').getBoundingClientRect(); d = { dx: e.clientX - r.left, dy: e.clientY - r.top, s }; head.setPointerCapture(e.pointerId); });
  head.addEventListener('pointermove', e => { if (!d) return; const x = Math.max(4, Math.min(d.s.width - box.offsetWidth - 4, e.clientX - d.s.left - d.dx)), y = Math.max(4, Math.min(d.s.height - 44, e.clientY - d.s.top - d.dy)); box.style.left = x + 'px'; box.style.top = y + 'px'; });
  head.addEventListener('pointerup', () => { if (d) { try { localStorage.setItem('rs.ctx', JSON.stringify({ l: box.style.left, t: box.style.top, m: box.classList.contains('min') })); } catch (e) {} } d = null; });
  try { const c = JSON.parse(localStorage.getItem('rs.ctx') || 'null'); if (c) { if (c.l) box.style.left = c.l; if (c.t) box.style.top = c.t; box.classList.toggle('min', !!c.m); } } catch (e) {}
  head.addEventListener('dblclick', e => { if (!e.target.closest('button')) $('ctxMin').click(); });
  $('ctxMin').onclick = () => { box.classList.toggle('min'); try { localStorage.setItem('rs.ctx', JSON.stringify({ l: box.style.left, t: box.style.top, m: box.classList.contains('min') })); } catch (e) {} $('ctxMin').setAttribute('aria-label', box.classList.contains('min') ? 'Expand tool options' : 'Collapse tool options'); };
})();

// ---------- right panel ----------
function boneOrder() {
  const kids = {}, roots = []; P.bones.forEach(b => { if (b.parent && P.bones.some(x => x.name === b.parent)) (kids[b.parent] = kids[b.parent] || []).push(b); else roots.push(b); });
  const out = [], walk = (b, d) => { out.push([b, d]); (kids[b.name] || []).forEach(c => walk(c, d + 1)); }; roots.forEach(r => walk(r, 0)); return out;
}
function boneList(opts = {}) {
  if (!P.bones.length) return `<div class="empty-note">No bones yet. ${step === 'skeleton' ? 'Pick <b>Add bone</b> and drag over the art.' : 'Add some in step 2, Skeleton.'}</div>`;
  return `<div class="list" id="blist">${boneOrder().map(([b, d]) => { const hid = hidden.has('b:' + b.name) || sideHidden(b.side);
    return `<div class="brow ${hid ? 'hid' : ''}" role="option" tabindex="0" aria-selected="${b.name === selBone}" data-b="${esc(b.name)}"><span class="ind" style="width:${Math.min(d, 7) * 12}px"></span><span class="dot" style="background:${COL[b.side]}"></span><b>${esc(b.name)}</b>
      <span style="display:flex;gap:4px;align-items:center">${b.ik ? '<span class="tag" title="Bends like a limb (IK)">IK</span>' : ''}<button class="mini" data-hide="${esc(b.name)}" aria-label="${hidden.has('b:' + b.name) ? 'Show' : 'Hide'} ${esc(b.name)}" title="${hidden.has('b:' + b.name) ? 'Show' : 'Hide'} on canvas">${ic(hidden.has('b:' + b.name) ? 'eyeoff' : 'eye')}</button></span></div>`; }).join('')}</div>`;
}
function wireBoneList() {
  document.querySelectorAll('#blist .brow').forEach(r => {
    const pick = () => { selBone = r.dataset.b; renderPanel(); renderCtx(); setHint(); draw(); };
    r.onclick = e => { if (e.target.closest('[data-hide]')) return; pick(); };
    r.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
  });
  document.querySelectorAll('[data-hide]').forEach(b => b.onclick = () => { const k = 'b:' + b.dataset.hide; hidden.has(k) ? hidden.delete(k) : hidden.add(k); renderPanel(); draw(); });
}
function sideToggles() {
  return `<div class="row" style="display:flex;gap:6px;flex-wrap:wrap">${[['near', 'R', 'Near side'], ['far', 'L', 'Far side'], ['mid', 'C', 'Centre']].map(([k, s, l]) =>
    `<button class="chip" data-side="${k}" aria-pressed="${!opt[k]}" title="Show or hide ${l.toLowerCase()} bones"><span class="dot" style="background:${COL[s]}"></span>${l}</button>`).join('')}</div>`;
}
function poseProps() {
  const b = selBone && byName()[selBone]; if (!b) return `<div class="sec"><p class="ex" style="margin:0">Click a bone to fine-tune it with sliders.</p></div>`;
  const p = pose[b.name] || {}, r = Math.round(p.rotation || 0), s = Math.round(((p.scale || [1])[0]) * 100);
  return `<div class="sec"><h2><span class="dot" style="background:${COL[b.side]}"></span><span class="grow">${esc(b.name)}</span><button class="btn sm" id="pbReset">Reset bone</button></h2>
    ${range('pbRot', 'Turn', -180, 180, r, v => v + '°')}${range('pbScl', 'Stretch', 30, 300, s, v => v + '%')}</div>`;
}
function renderPanel() {
  const pn = $('panel'); if (!P) { pn.innerHTML = ''; return; }
  let h = '';
  if (step === 'layers') {
    h += `<div class="sec"><h2><span class="grow">Layers</span><button class="btn sm" id="addL">${ic('plus')}Add</button></h2><p class="ex">Each layer moves on its own. Split where things overlap: arms, legs, ears, tail. Top of the list is in front; drag rows to reorder.</p>
      <div class="list" id="llist">${P.parts.map((p, k) => k).reverse().map(k => { const p = P.parts[k];
        return `<div class="lrow" role="option" tabindex="0" draggable="true" aria-selected="${k === selPart}" data-k="${k}" style="--c:rgb(${p.color.join(',')})"><span class="grip" aria-hidden="true">⋮⋮</span><canvas width="72" height="72" data-thumb="${k}"></canvas>
          <span class="nm"><b>${esc(p.name)}</b><small>${p.built ? (p.bones.length ? 'follows ' + esc(p.bones.slice(0, 2).join(', ')) + (p.bones.length > 2 ? ` +${p.bones.length - 2}` : '') : 'no bones yet') : 'empty: paint to fill'}</small></span>
          <span class="tools"><button class="mini" data-eye="${k}" aria-label="${p.visible ? 'Hide' : 'Show'} ${esc(p.name)}" title="${p.visible ? 'Hide' : 'Show'}">${ic(p.visible ? 'eye' : 'eyeoff')}</button></span></div>`; }).join('')}</div>
      ${P.parts.length ? '' : '<div class="empty-note">No layers. Add one to start.</div>'}</div>`;
    const p = P.parts[selPart];
    if (p) { h += `<div class="sec"><h2><span class="dot" style="background:rgb(${p.color.join(',')})"></span><span class="grow">${esc(p.name)}</span>
        <button class="mini" id="upL" title="Bring forward" aria-label="Bring forward" ${selPart === P.parts.length - 1 ? 'disabled' : ''}>${ic('up')}</button><button class="mini" id="dnL" title="Send backward" aria-label="Send backward" ${selPart === 0 ? 'disabled' : ''}>${ic('down')}</button><button class="mini" id="delL" title="Delete layer" aria-label="Delete layer">${ic('trash')}</button></h2>
      <label class="lbl" for="lName">Name</label><input type="text" id="lName" value="${esc(p.name)}">
      <label class="lbl">Moves with</label><div class="seg" role="group" aria-label="Which bones move this layer"><button id="bAuto" aria-pressed="${p.bonesAuto}">Bones inside it</button><button id="bMan" aria-pressed="${!p.bonesAuto}">Bones I choose</button></div>
      <div class="chips" id="lBones" style="margin-top:8px">${P.bones.length ? P.bones.map(b => `<button class="chip" data-lb="${esc(b.name)}" aria-pressed="${p.bones.includes(b.name)}" ${p.bonesAuto ? 'disabled' : ''}><span class="dot" style="background:${COL[b.side]}"></span>${esc(b.name)}</button>`).join('') : '<span class="empty-note">Bones appear here after step 2.</span>'}</div>
      <p class="ex" style="margin-top:8px">${p.built ? `${p.built.n.toLocaleString()} mesh points · weights ${p.painted ? 'hand-painted' : 'automatic'}` : 'Empty: use Paint to fill it.'}</p></div>`; }
    h += `<div class="sec"><h2>Mesh detail</h2><p class="ex">Spacing between mesh points. Smaller bends more smoothly but is heavier.</p>${range('lSp', 'Spacing', 6, 28, P.spacing, v => v + 'px')}</div>`;
    h += `<div class="next"><button class="btn pri wide" data-go="skeleton">Next: Skeleton →</button></div>`;
  } else if (step === 'skeleton') {
    const by = byName(), b = selBone && by[selBone];
    if (!b) h += `<div class="sec"><h2>Skeleton</h2><p class="ex">Bones are the handles you'll pose with. Put joints where the art bends: shoulder, elbow, wrist, hip, knee… Start from a template below, or pick <b>Add bone</b> and draw your own. Click a bone to edit it.</p></div>`;
    if (!b) h += `<div class="sec"><h2>Start from a template</h2><p class="ex">A ready-made humanoid skeleton, fitted to your character. Then drag the joints onto the art.</p>
      <label class="toggle"><span>Ears (two bones each)</span><input type="checkbox" id="tEars"></label><label class="toggle"><span>Tail</span><input type="checkbox" id="tTail"></label>
      <button class="btn ${P.bones.length ? '' : 'pri'} wide" id="tAdd" style="margin-top:8px">${ic('skel')}${P.bones.length ? 'Replace with humanoid template' : 'Add humanoid skeleton'}</button></div>`;
    if (b) { const opts = ['<option value="">None (top of a chain)</option>'].concat(P.bones.filter(x => x.name !== b.name && !isAncestor(b.name, x.name)).map(x => `<option ${x.name === b.parent ? 'selected' : ''}>${esc(x.name)}</option>`));
      h += `<div class="sec"><h2><span class="dot" style="background:${COL[b.side]}"></span><span class="grow">${esc(b.name)}</span><button class="mini" id="delB" title="Delete bone (Delete)" aria-label="Delete bone">${ic('trash')}</button></h2>
        <label class="lbl" for="bName">Name</label><input type="text" id="bName" value="${esc(b.name)}">
        <label class="lbl">Side</label><div class="seg" style="--n:3" role="group" aria-label="Side">${[['R', 'Near'], ['C', 'Centre'], ['L', 'Far']].map(([s, l]) => `<button data-bs="${s}" aria-pressed="${b.side === s}"><span class="dot" style="background:${COL[s]};width:8px;height:8px;margin-right:5px"></span>${l}</button>`).join('')}</div>
        <label class="lbl" for="bPar">Attached to</label><select id="bPar">${opts.join('')}</select>
        <label class="toggle" style="margin-top:10px"><span>Bends like a limb (IK)<br><small style="color:var(--dim)">For forearms and shins: drag the hand or foot and this joint bends.</small></span><input type="checkbox" id="bIK" ${b.ik ? 'checked' : ''} ${b.parent ? '' : 'disabled'}></label></div>`; }
    h += `<div class="sec"><h2><span class="grow">All bones</span><span style="font-weight:400;color:var(--dim)">${P.bones.length}</span></h2><div class="scroll">${boneList()}</div></div><div class="sec"><h2>Show</h2>${sideToggles()}</div>`;
    h += `<div class="next"><button class="btn pri wide" data-go="weights">Next: Weights →</button></div>`;
  } else if (step === 'weights') {
    h += `<div class="sec"><h2>Weights</h2><p class="ex">Pick a bone to see how strongly it pulls the art. Weights are set automatically; paint only where a bend looks wrong. Tip: pose something in step 4, then come back and paint while it's bent.</p><div class="legend"></div><div><span>ignores</span><span>follows fully</span></div></div>
      <div class="sec"><h2>Bones</h2><div class="scroll">${boneList()}</div></div>
      <div class="sec"><button class="btn sm wide" id="autoW">Reset all weights to automatic</button></div>
      <div class="next"><button class="btn pri wide" data-go="pose">Next: Pose →</button></div>`;
  } else {
    h += `<div class="sec"><h2>Pose &amp; test</h2><p class="ex">Drag joints to move the character. Nothing here changes the rig; it's for trying it out (the pose is saved too).</p><button class="btn sm wide" id="resetP">Reset pose</button></div>
      ${poseProps()}<div class="sec"><h2>Bones</h2><div class="scroll">${boneList()}</div></div><div class="sec"><h2>Show</h2>${sideToggles()}</div>
      <div class="next"><div class="callout" style="margin-bottom:10px">Happy with it? <b>Save</b> keeps everything (image included) in one file you can open later.</div><button class="btn pri wide" id="saveP">${ic('save')}Save project</button></div>`;
  }
  pn.innerHTML = h;
  // wiring
  const on = (id, ev, fn) => { const e = $(id); if (e) e[ev] = fn; };
  pn.querySelectorAll('[data-go]').forEach(b => b.onclick = () => setStep(b.dataset.go));
  pn.querySelectorAll('[data-side]').forEach(b => b.onclick = () => { opt[b.dataset.side] = !opt[b.dataset.side]; renderPanel(); draw(); });
  wireBoneList();
  on('addL', 'onclick', addLayer); on('delL', 'onclick', () => deleteLayer(selPart));
  on('upL', 'onclick', () => moveLayer(selPart, selPart + 1)); on('dnL', 'onclick', () => moveLayer(selPart, selPart - 1));
  on('lName', 'onchange', () => { const v = $('lName').value.trim(); if (v && P.parts[selPart]) { record(capProject()); P.parts[selPart].name = v; renderPanel(); renderCtx(); setHint(); } });
  on('bAuto', 'onclick', () => { const p = P.parts[selPart]; record(capProject()); p.bonesAuto = true; refreshBinding(); renderPanel(); draw(); });
  on('bMan', 'onclick', () => { const p = P.parts[selPart]; record(capProject()); p.bonesAuto = false; renderPanel(); });
  pn.querySelectorAll('[data-lb]').forEach(c => c.onclick = () => { const p = P.parts[selPart], bn = c.dataset.lb; record(capProject());
    p.bones = p.bones.includes(bn) ? p.bones.filter(x => x !== bn) : p.bones.concat([bn]); const by = byName(), root = p.bones.find(n => !p.bones.includes(by[n].parent));
    p.parentInfluence = p.bones.length > 1 && root && by[root].parent ? by[root].parent : null; if (p.built) { p.built.auto = autoWeights(p, p.built.V); if (!p.painted) p.built.skin = p.built.auto; } renderPanel(); draw(); });
  on('lSp', 'oninput', () => { $('lSpo').textContent = $('lSp').value + 'px'; });
  on('lSp', 'onchange', () => { record(capProject()); P.spacing = +$('lSp').value; buildAll(); renderPanel(); draw(); toast(`Meshes rebuilt with ${P.spacing}px spacing.`); });
  // layer rows: select, visibility, drag reorder, thumbnails
  pn.querySelectorAll('.lrow').forEach(r => {
    const k = +r.dataset.k, pick = () => { selPart = k; ovPaint(0, 0, P.W, P.H); renderPanel(); renderCtx(); setHint(); draw(); };
    r.onclick = e => { if (e.target.closest('[data-eye]')) return; pick(); };
    r.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } if (e.altKey && e.key === 'ArrowUp') moveLayer(k, k + 1); if (e.altKey && e.key === 'ArrowDown') moveLayer(k, k - 1); };
    r.ondragstart = e => { e.dataTransfer.setData('text/x-layer', String(k)); e.dataTransfer.effectAllowed = 'move'; };
    r.ondragover = e => { if (e.dataTransfer.types.includes('text/x-layer')) { e.preventDefault(); r.classList.add('dragover'); } };
    r.ondragleave = () => r.classList.remove('dragover');
    r.ondrop = e => { e.preventDefault(); r.classList.remove('dragover'); const from = +e.dataTransfer.getData('text/x-layer'); moveLayer(from, k); };
  });
  pn.querySelectorAll('[data-eye]').forEach(b => b.onclick = () => { const p = P.parts[+b.dataset.eye]; p.visible = !p.visible; ovPaint(0, 0, P.W, P.H); renderPanel(); draw(); });
  pn.querySelectorAll('[data-thumb]').forEach(c => { const p = P.parts[+c.dataset.thumb]; if (!p || !p.built) return; const x = c.getContext('2d'), s = p.built.canvas, f = Math.min(72 / s.width, 72 / s.height); x.drawImage(s, (72 - s.width * f) / 2, (72 - s.height * f) / 2, s.width * f, s.height * f); });
  // bone props
  const by = byName(), b = selBone && by[selBone];
  if (b) {
    on('bName', 'onchange', () => { if (renameBone(b.name, $('bName').value.trim())) { renderPanel(); renderCtx(); draw(); } else $('bName').value = b.name; });
    pn.querySelectorAll('[data-bs]').forEach(x => x.onclick = () => { record(capState()); b.side = x.dataset.bs; renderPanel(); draw(); });
    on('bPar', 'onchange', () => { record(capState()); b.parent = $('bPar').value || null; indexJoints(); refreshBinding(); renderPanel(); draw(); });
    on('bIK', 'onchange', () => { record(capState()); b.ik = $('bIK').checked; renderPanel(); draw(); });
    on('delB', 'onclick', () => deleteBone(b.name));
  }
  on('autoW', 'onclick', () => { record(capWeights(P.parts.filter(p => p.built))); P.parts.forEach(p => { if (p.built) { p.built.auto = autoWeights(p, p.built.V); p.built.skin = p.built.auto; p.painted = false; } }); renderPanel(); draw(); toast('All weights are automatic again.', 'Undo', doUndo); });
  on('resetP', 'onclick', () => { record(capState()); pose = {}; renderPanel(); draw(); });
  on('tAdd', 'onclick', () => addTemplate($('tEars').checked, $('tTail').checked));
  if (selBone && $('pbRot')) { let pre = null; const startEdit = () => { if (!pre) pre = capState(); }, endEdit = () => { if (pre) { undoS.push(pre); redoS = []; syncUndo(); markDirty(); pre = null; } };
    $('pbRot').oninput = () => { startEdit(); setP(selBone, 'rotation', +$('pbRot').value); $('pbRoto').textContent = $('pbRot').value + '°'; draw(); };
    $('pbScl').oninput = () => { startEdit(); const v = +$('pbScl').value / 100, s0 = (pose[selBone] || {}).scale || [1, 1]; setP(selBone, 'scale', [v, s0[1]]); $('pbSclo').textContent = $('pbScl').value + '%'; draw(); };
    $('pbRot').onchange = endEdit; $('pbScl').onchange = endEdit;
    on('pbReset', 'onclick', () => { record(capState()); delete pose[selBone]; renderPanel(); draw(); }); }
  on('saveP', 'onclick', () => saveProject(false));
  const sr = pn.querySelector('.scroll [aria-selected=true]'); if (sr) sr.scrollIntoView({ block: 'nearest' });
  updateSteps();
}

// ================= canvas interaction =================
// screen -> image pixels from the view's own on-screen box (robust to browser zoom; Safari's getScreenCTM is wrong when the page is zoomed)
const toSvg = ev => { const r = $('view').getBoundingClientRect(); return { x: (ev.clientX - r.left) / r.width * P.W, y: (ev.clientY - r.top) / r.height * P.H }; };
let fitted = true, gest = null, nudgeT = 0;
function applyView() { const v = $('view'); v.style.width = P.W + 'px'; v.style.height = P.H + 'px'; v.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.z})`; $('zVal').textContent = Math.round(view.z * 100) + '%'; draw(); }
function fit() {   // leave room for the floating tool box when there's space for it
  const r = $('stage').getBoundingClientRect(), box = $('ctx'), L = !box.hidden && !box.classList.contains('min') && r.width > 700 ? box.offsetLeft + box.offsetWidth + 16 : 20;
  const z = Math.min((r.width - L - 20) / P.W, (r.height - 90) / P.H); view = { z, x: L + (r.width - L - 20 - P.W * z) / 2, y: (r.height - 60 - P.H * z) / 2 + 6 }; fitted = true; applyView(); }
function zoomAt(f, cx, cy) { const r = $('stage').getBoundingClientRect(), x = cx - r.left, y = cy - r.top, nz = Math.max(0.05, Math.min(16, view.z * f)); view.x = x - (x - view.x) * nz / view.z; view.y = y - (y - view.y) * nz / view.z; view.z = nz; fitted = false; applyView(); }
function zoomTo(z, cx, cy) { zoomAt(z / view.z, cx, cy); }
const zoomC = f => { const r = $('stage').getBoundingClientRect(); zoomAt(f, r.left + r.width / 2, r.top + r.height / 2); };
function panBy(dx, dy) { view.x += dx; view.y += dy; fitted = false; applyView(); }
// wheel / trackpad: scroll pans (Shift = sideways for mouse wheels), pinch or Ctrl/Cmd/Alt + scroll zooms
$('stage').addEventListener('wheel', ev => {
  if (!P || ev.target.closest('.ctx,.start')) return; ev.preventDefault();
  let dx = ev.deltaX, dy = ev.deltaY; const k = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? 400 : 1; dx *= k; dy *= k;
  if (ev.ctrlKey || ev.metaKey || ev.altKey) { if (gest) return; const d = Math.max(-40, Math.min(40, dy)); zoomAt(Math.exp(-d * 0.01), ev.clientX, ev.clientY); }
  else { if (ev.shiftKey && !dx) { dx = dy; dy = 0; } panBy(-dx, -dy); }
  if (brush) { const m = toSvg(ev); brush = { ...brush, x: m.x, y: m.y }; }
}, { passive: false });
// Safari trackpad pinch arrives as gesture events
$('stage').addEventListener('gesturestart', e => { if (!P) return; e.preventDefault(); gest = { z: view.z }; });
$('stage').addEventListener('gesturechange', e => { if (!P || !gest) return; e.preventDefault(); zoomTo(gest.z * e.scale, e.clientX, e.clientY); });
$('stage').addEventListener('gestureend', e => { e.preventDefault(); gest = null; });
$('zIn').onclick = () => zoomC(1.25); $('zOut').onclick = () => zoomC(0.8); $('zFit').onclick = fit;
$('zVal').onclick = () => { if (Math.abs(view.z - 1) < 0.01) fit(); else zoomC(1 / view.z); };
$('zVal').title = 'Click: actual size (100%) / fit';
const vbtn = (id, k) => { $(id).onclick = () => { vis[k] = !vis[k]; $(id).setAttribute('aria-pressed', vis[k]); if (k === 'ref') $('ref').style.opacity = vis.ref ? 0.45 : 0; draw(); }; };
vbtn('vSkel', 'skel'); vbtn('vMesh', 'mesh'); vbtn('vHeat', 'heat'); vbtn('vRef', 'ref');

const surf = $('stage'), skip = ev => !!ev.target.closest('.ctx,.cbar,.start,.toasts,.toast');
surf.addEventListener('contextmenu', ev => { if (skip(ev)) return; ev.preventDefault(); const t = ev.target.closest('[data-k]'); if (!t || step === 'layers') return; hidden.add(t.dataset.k + ':' + t.dataset.n); hover = null; $('tip').style.display = 'none'; renderPanel(); draw();
  toast(`Hid ${t.dataset.k === 'b' ? 'bone' : 'joint'} <b>${esc(t.dataset.n)}</b>.`, 'Show it', () => { hidden.delete(t.dataset.k + ':' + t.dataset.n); renderPanel(); draw(); }); });
const touches = new Map(); let pinch = null;
function cancelAction() {
  if (stroke) { stroke.lab.forEach((v, i) => P.labels[i] = v); if (stroke.und.size && stroke.part) stroke.und.forEach((v, i) => stroke.part.under[i] = v); const r = stroke.rect; stroke = null; ovPaint(r[0], r[1], r[2], r[3]); }
  if (wpaint) { if (wpaint.moved && undoS.length && undoS[undoS.length - 1].kind === 'w') apply(undoS.pop()); wpaint = null; syncUndo(); }
  if (drag) { if (drag.pose0) pose = drag.pose0; if (drag.joints0) P.joints = drag.joints0; drag = null; }
  draw();
}
function pinchState() { const [a, b] = [...touches.values()]; return { cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; }
surf.addEventListener('pointerdown', ev => { if (ev.pointerType === 'touch') { touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY }); if (touches.size === 2) { cancelAction(); pinch = pinchState(); } } }, true);
surf.addEventListener('pointermove', ev => {
  if (ev.pointerType !== 'touch' || !touches.has(ev.pointerId)) return; touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  if (pinch && touches.size >= 2) { const n = pinchState(); view.x += n.cx - pinch.cx; view.y += n.cy - pinch.cy; zoomAt(n.d / pinch.d, n.cx, n.cy); pinch = n; ev.stopImmediatePropagation(); }
}, true);
const touchEnd = ev => { if (ev.pointerType !== 'touch') return; touches.delete(ev.pointerId); if (pinch) { if (touches.size < 2) pinch = null; ev.stopImmediatePropagation(); } };
surf.addEventListener('pointerup', touchEnd, true); surf.addEventListener('pointercancel', touchEnd, true);
surf.addEventListener('pointerdown', ev => {
  if (!P || skip(ev) || pinch) return;
  if (ev.button === 1 || (ev.button === 0 && (spaceDown || tool === 'pan'))) { ev.preventDefault(); pan = { x: ev.clientX, y: ev.clientY, vx: view.x, vy: view.y }; $('stage').style.cursor = 'grabbing'; $('view').style.cursor = 'grabbing'; surf.setPointerCapture(ev.pointerId); return; }
  if (ev.button !== 0) return;
  const m = toSvg(ev), t = ev.target.closest('[data-k]');
  if (step === 'layers') {
    ev.preventDefault();
    if (!P.parts[selPart] && tool !== 'erase') { toast('Add a layer first (right panel).'); return; }
    stroke = { lab: new Map(), und: new Map(), affected: new Set(), rect: [1e9, 1e9, -1e9, -1e9], last: [m.x, m.y], ctrl: ev.ctrlKey || ev.metaKey, part: P.parts[selPart] };
    layerDab(m.x, m.y); surf.setPointerCapture(ev.pointerId); return;
  }
  if (step === 'weights' && tool === 'wbrush') { ev.preventDefault(); wpaint = { start: [m.x, m.y], t, moved: false, parts: [], last: [m.x, m.y], sub: ev.ctrlKey || ev.metaKey }; surf.setPointerCapture(ev.pointerId); return; }
  if (step === 'skeleton' && tool === 'addbone') { ev.preventDefault(); const j = t && t.dataset.k === 'j' ? t.dataset.n : null, s = j ? P.joints[j].slice() : [m.x, m.y];
    drag = { add: true, from: j, start: s, addLine: [s[0], s[1], m.x, m.y] }; surf.setPointerCapture(ev.pointerId); return; }
  if (step === 'weights') { if (t) { selBone = t.dataset.k === 'b' ? t.dataset.n : (tailOf[t.dataset.n] || rootBoneOf(t.dataset.n)); renderPanel(); renderCtx(); setHint(); draw(); } return; }
  if (!t) { if (selBone) { selBone = null; renderPanel(); renderCtx(); draw(); } return; }
  ev.preventDefault(); const pre = capState(); const k = t.dataset.k, n = t.dataset.n; selJoint = k === 'j' ? n : null;
  if (k === 'b') selBone = n; else if (step === 'skeleton') selBone = tailOf[n] || rootBoneOf(n);
  drag = { t: { k, n }, pre, start: [m.x, m.y], P: jointPos(lastSol), pose0: JSON.parse(JSON.stringify(pose)), joints0: JSON.parse(JSON.stringify(P.joints)), moved: false };
  surf.setPointerCapture(ev.pointerId); renderPanel(); renderCtx(); draw();
});
surf.addEventListener('pointermove', ev => {
  if (!P || (skip(ev) && !stroke && !wpaint && !drag && !pan)) { if (P && brush && skip(ev)) { brush = null; draw(); } return; }
  if (pan) { view.x = pan.vx + ev.clientX - pan.x; view.y = pan.vy + ev.clientY - pan.y; applyView(); return; }
  const m = toSvg(ev), tip = $('tip');
  $('pos').textContent = m.x >= 0 && m.y >= 0 && m.x < P.W && m.y < P.H ? `${Math.round(m.x)}, ${Math.round(m.y)}` : '';
  brush = { x: m.x, y: m.y, ctrl: ev.ctrlKey || ev.metaKey };
  if (step === 'layers') { if (stroke) strokeTo(stroke, m.x, m.y, opt.pR, layerDab); draw(); return; }
  if (step === 'weights' && wpaint) {
    if (!wpaint.moved && Math.hypot(m.x - wpaint.start[0], m.y - wpaint.start[1]) > 3 / view.z) { wpaint.moved = true; if (!wBegin(wpaint.start[0], wpaint.start[1])) { wpaint = null; draw(); return; } }
    if (wpaint.moved) strokeTo(wpaint, m.x, m.y, opt.wR, wDab); draw(); return;
  }
  if (drag && drag.add) { drag.addLine = [drag.start[0], drag.start[1], m.x, m.y]; draw(); return; }
  if (!drag) {
    const t = ev.target.closest('[data-k]'), h = t ? { k: t.dataset.k, n: t.dataset.n } : null;
    if (h) { const r = $('stage').getBoundingClientRect(), by = byName(); tip.style.display = 'block'; tip.style.left = (ev.clientX - r.left) + 'px'; tip.style.top = (ev.clientY - r.top) + 'px'; tip.textContent = h.k === 'j' ? h.n : h.n; tip.style.borderLeft = '4px solid ' + COL[h.k === 'b' ? (by[h.n] || {}).side || 'C' : sideOf(h.n)]; }
    else tip.style.display = 'none';
    if (JSON.stringify(h) !== JSON.stringify(hover)) hover = h; draw(); return;
  }
  drag.moved = true; tip.style.display = 'none';
  const { t, P: P0 } = drag, dx = m.x - drag.start[0], dy = m.y - drag.start[1];
  if (step === 'skeleton') {
    let js;
    if (ev.shiftKey) {                      // the joint/bone plus everything hanging off it
      const start = t.k === 'b' ? [t.n] : P.bones.filter(b => b.head === t.n).map(b => b.name), set = new Set();
      const walk = n => { if (set.has(n)) return; set.add(n); P.bones.forEach(c => { if (c.parent === n) walk(c.name); }); }; start.forEach(walk);
      const outside = new Set(); P.bones.forEach(b => { if (!set.has(b.name)) { outside.add(b.head); outside.add(b.tail); } });
      js = new Set(); P.bones.forEach(b => { if (set.has(b.name)) [b.head, b.tail].forEach(j => { if (!outside.has(j)) js.add(j); }); });
      if (t.k === 'j') js.add(t.n);
    } else js = t.k === 'j' ? [t.n] : (b => [b.head, b.tail])(byName()[t.n]);
    for (const j in drag.joints0) P.joints[j] = drag.joints0[j].slice();
    for (const j of js) P.joints[j] = [drag.joints0[j][0] + dx, drag.joints0[j][1] + dy];
    $('hint').innerHTML = ev.shiftKey ? '<b>Moving with everything attached.</b> Let go of Shift to move just this one.' : HINTS.select();
    draw(); return;
  }
  pose = JSON.parse(JSON.stringify(drag.pose0)); const sol = solve(), ch = opt.ik ? ikChainFor(t) : null;
  if (ch) { const by = byName(), pawB = ch.paw ? by[ch.paw] : null, grab = t.k === 'j' ? P0[t.n] : drag.start;
    const far = solveIK(ch, [m.x - grab[0] + P0[ch.eff][0], m.y - grab[1] + P0[ch.eff][1]], pawB ? ang(P0[pawB.head], P0[pawB.tail]) : null, ev.altKey);
    $('hint').innerHTML = far ? '<b>Out of reach</b>: the limb is fully stretched.' : `<b>IK</b>: bending ${esc(ch.upper)} and ${esc(ch.mid)} to reach.`; }
  else if (t.k === 'j' && !tailOf[t.n]) { const bn = rootBoneOf(t.n); if (bn) { const bs = sol.base[bn], det = bs[0]*bs[3] - bs[1]*bs[2], lx = (bs[3]*dx - bs[2]*dy) / det, ly = (-bs[1]*dx + bs[0]*dy) / det, tr = (pose[bn] || {}).translate || [0, 0]; setP(bn, 'translate', [tr[0] + lx, tr[1] + ly]); } }
  else { const bn = t.k === 'b' ? t.n : tailOf[t.n], b = byName()[bn], h = P0[b.head], tl = P0[b.tail];
    setP(bn, 'rotation', ((pose[bn] || {}).rotation || 0) + wrap(ang(h, [m.x, m.y]) - ang(h, tl)));
    if (t.k === 'j' && ev.shiftKey) { const cur = Math.hypot(tl[0]-h[0], tl[1]-h[1]), want = Math.hypot(m.x-h[0], m.y-h[1]), s0 = (pose[bn] || {}).scale || [1, 1]; if (cur > 1) setP(bn, 'scale', [Math.max(0.3, Math.min(3, s0[0] * want / cur)), s0[1]]); } }
  draw();
});
function endDrag() {
  if (pan) { pan = null; setCursor(); return; }
  if (stroke) { const s = stroke; stroke = null;
    if (s.lab.size || s.und.size) { record({ kind: 'stroke', lab: s.lab, alp: null, und: s.und.size ? s.und : null, part: s.part, affected: [...s.affected], rect: s.rect }); rebuildAfter([...s.affected], s.rect); renderPanel(); }
    draw(); return; }
  if (wpaint) { const p = wpaint; wpaint = null;
    if (!p.moved) { if (p.t) { const k = p.t.dataset.k, n = p.t.dataset.n; selBone = k === 'b' ? n : (tailOf[n] || rootBoneOf(n)); renderCtx(); setHint(); } else { wpaint = p; wBegin(p.start[0], p.start[1]); wpaint = null; } }
    renderPanel(); draw(); return; }
  if (!drag) return;
  if (drag.add) { const d = drag; drag = null; const [x0, y0, x1, y1] = d.addLine; if (Math.hypot(x1 - x0, y1 - y0) > 6 / view.z) addBone([x0, y0], [x1, y1], d.from); else draw(); return; }
  if (drag.moved) { undoS.push(drag.pre); redoS = []; syncUndo(); markDirty(); if (step === 'skeleton') refreshBinding(); renderPanel(); }
  drag = null; setHint(); draw();
}
surf.addEventListener('pointerup', endDrag); surf.addEventListener('pointercancel', endDrag);
surf.addEventListener('pointerleave', () => { $('tip').style.display = 'none'; if (!stroke && !wpaint) { brush = null; if (P) draw(); } });

// ================= keyboard =================
document.addEventListener('keydown', ev => {
  if (!$('help').hidden) { if (ev.key === 'Escape' || ev.key === '?') closeHelp(); return; }
  const typing = ev.target.matches('input[type=text],textarea,select');
  const mod = ev.ctrlKey || ev.metaKey, k = ev.key.toLowerCase();
  if (mod && k === 's') { ev.preventDefault(); if (P) saveProject(false); return; }
  if (mod && k === 'o') { ev.preventDefault(); $('anyIn').click(); return; }
  if (P && mod && (ev.key === '=' || ev.key === '+')) { ev.preventDefault(); zoomC(1.25); return; }
  if (P && mod && ev.key === '-') { ev.preventDefault(); zoomC(0.8); return; }
  if (P && mod && ev.key === '0') { ev.preventDefault(); fit(); return; }
  if (P && mod && ev.key === '1') { ev.preventDefault(); zoomC(1 / view.z); return; }
  if (typing) return;
  if (mod && k === 'z') { ev.preventDefault(); ev.shiftKey ? doRedo() : doUndo(); return; }
  if (mod && k === 'y') { ev.preventDefault(); doRedo(); return; }
  if (ev.key === '?') { openHelp(); return; }
  if (!P) return;
  if (ev.code === 'Space') { if (!spaceDown) { spaceDown = true; setCursor(); } ev.preventDefault(); return; }
  if (['1', '2', '3', '4'].includes(ev.key) && !mod) { setStep(['layers', 'skeleton', 'weights', 'pose'][+ev.key - 1]); return; }
  const keyTool = TOOLS[step].find(t => t !== '|' && t[3].toLowerCase() === k); if (keyTool && !mod) { setTool(keyTool[0]); return; }
  if (k === 'f' || ev.key === '0') fit(); if (ev.key === '+' || ev.key === '=') zoomC(1.25); if (ev.key === '-') zoomC(0.8);
  if (k === 'k' && !$('vSkel').disabled) $('vSkel').click(); if (k === 'm') $('vMesh').click(); if (k === 'w') $('vHeat').click();
  if (ev.key === '[' || ev.key === ']') { const d = ev.key === ']' ? 1.15 : 1 / 1.15; if (step === 'weights') opt.wR = Math.round(Math.max(4, Math.min(200, opt.wR * d + (d > 1 ? 1 : -1)))); else opt.pR = Math.round(Math.max(2, Math.min(150, opt.pR * d + (d > 1 ? 1 : -1)))); renderCtx(); draw(); }
  if (ev.key === 'Escape') { if (stroke || wpaint || drag) { cancelAction(); return; } selBone = null; selJoint = null; renderPanel(); renderCtx(); setHint(); draw(); }
  if (ev.key.startsWith('Arrow') && step === 'skeleton' && !ev.altKey) {
    const j = selJoint && P.joints[selJoint] ? selJoint : (selBone && byName()[selBone] ? byName()[selBone].tail : null);
    if (j) { ev.preventDefault(); const d = ev.shiftKey ? 10 : 1, v = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[ev.key];
      const last = undoS[undoS.length - 1]; if (!(last && last.nudge === j && Date.now() - last.t < 800)) { const e = capState(); e.nudge = j; record(e); } undoS[undoS.length - 1].t = Date.now();
      P.joints[j] = [P.joints[j][0] + v[0], P.joints[j][1] + v[1]]; clearTimeout(nudgeT); nudgeT = setTimeout(() => { refreshBinding(); renderPanel(); draw(); }, 300); draw(); } }
  if ((ev.key === 'Delete' || ev.key === 'Backspace') && step === 'skeleton' && selBone) { ev.preventDefault(); deleteBone(selBone); }
});
document.addEventListener('keyup', ev => { if (ev.code === 'Space') { spaceDown = false; setCursor(); } });
window.addEventListener('blur', () => { if (spaceDown) { spaceDown = false; setCursor(); } });
window.addEventListener('resize', () => { if (!P) return; if (fitted) fit(); else draw(); });

// ================= projects: start, open, save =================
function startProject(o, keepView) {
  if (P) P.parts.forEach(freeGL);
  P = o; pose = {}; selBone = null; selPart = Math.max(0, P.parts.length - 1); undoS = []; redoS = []; hidden.clear(); syncUndo();
  svg.setAttribute('viewBox', `0 0 ${P.W} ${P.H}`); $('start').hidden = true; $('work').classList.remove('noproj'); $('cbar').hidden = false; $('saveB').disabled = false;
  $('projName').disabled = false; $('projName').value = P.name;
  const c = document.createElement('canvas'); c.width = P.W; c.height = P.H; const x = c.getContext('2d'), d = x.createImageData(P.W, P.H); d.data.set(P.img); x.putImageData(d, 0, 0); $('ref').src = c.toDataURL();
  indexJoints(); ovInit(); const ms = buildAll(); setStep(step); fit(); dirty = false; $('saved').textContent = '';
  return ms;
}
async function newFromImage(f) {
  const url = URL.createObjectURL(f), im = await loadImg(url); URL.revokeObjectURL(url);
  let w = im.naturalWidth, h = im.naturalHeight; const sc = Math.min(1, 2048 / Math.max(w, h)); w = Math.round(w * sc); h = Math.round(h * sc);
  const img = new Uint8ClampedArray(pixelsOf(im, w, h)), labels = new Uint8Array(w * h); let clear = 0;
  for (let i = 0; i < w * h; i++) { if (img[i*4+3] > 8) labels[i] = 1; else clear++; }
  step = 'layers';
  startProject({ name: f.name.replace(/\.[^.]+$/, ''), W: w, H: h, img, labels, parts: [newPart('body', 0)], joints: {}, bones: [], spacing: 10 });
  if (clear < w * h * 0.02) { setTool('erase'); toast('This image has a solid background. Use <b>Remove background</b> in the Erase options, then split it into layers.', null, null, 9000); }
  else toast('Everything starts on one layer, “body”. Add layers for parts that move on their own.', null, null, 7000);
  if (sc < 1) toast(`Scaled down to ${w}×${h} to keep things fast.`);
  markDirty();
}
async function openProject(s, fname) {
  if (!s || !s.joints || !s.bones) throw new Error("this file isn't a Rig Studio project");
  const layers = s.layers || s.parts;
  if (!s.image || !s.labels || !layers) {        // an old spec without image: skeleton and pose only
    if (!P) throw new Error('this older file has no image inside; open the image first, then this file');
    record(capState()); P.joints = s.joints; P.bones = s.bones.map(b => ({ name: b.name, parent: b.parent, head: b.head, tail: b.tail, side: b.side || sideOf(b.name), ik: !!b.ik || /forearm|shin/.test(b.name) }));
    readPose(s); indexJoints(); refreshBinding(); renderPanel(); draw(); return `Loaded the skeleton and pose from ${fname}.`;
  }
  const W = s.image.width, H = s.image.height, [im, lm] = await Promise.all([loadImg(s.image.src), loadImg(s.labels)]);
  const img = new Uint8ClampedArray(pixelsOf(im, W, H)), lp = pixelsOf(lm, W, H), labels = new Uint8Array(W * H); for (let i = 0; i < W * H; i++) labels[i] = lp[i * 4];
  const parts = [];
  for (let k = 0; k < layers.length; k++) {
    const q = layers[k], p = newPart(q.name, k);
    Object.assign(p, { color: q.color || p.color, visible: q.visible !== false, bonesAuto: !!q.bonesAuto, bones: q.bones || [], parentInfluence: q.parentInfluence || null, underRadius: q.underRadius ?? 12 });
    if (q.under && q.under.mask) { const [x, y, w, h] = q.under.rect, um = pixelsOf(await loadImg(q.under.mask), w, h); p.under = new Uint8Array(W * H);
      for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) if (um[(yy * w + xx) * 4] > 127 && x + xx < W && y + yy < H) p.under[(y + yy) * W + x + xx] = 1; }
    parts.push(p);
  }
  step = s.editor && s.editor.step || 'layers';
  const ms = startProject({ name: (s.meta && s.meta.name) || fname.replace(/\.rig\.json$|\.json$/, ''), W, H, img, labels, parts, spacing: (s.settings && s.settings.meshSpacing) || 10,
    joints: s.joints, bones: s.bones.map(b => ({ name: b.name, parent: b.parent || null, head: b.head, tail: b.tail, side: b.side || sideOf(b.name), ik: !!b.ik })) });
  let nw = 0;
  layers.forEach((q, k) => {
    const p = P.parts[k], w = q.weights; if (!p.built || !w || !w.perVertex || !q.mesh || !w.painted) return;
    const by = byName(), idx = new Map(); q.mesh.vertices.forEach((v, i) => idx.set(Math.round(v[0]) + ',' + Math.round(v[1]), i));
    const list = w.bones.filter(b => by[b]), nb = list.length; if (!nb) return; const Wd = new Float32Array(p.built.n * nb), remap = w.bones.map(b => list.indexOf(b)), anb = p.built.auto.list.length;
    for (let i = 0; i < p.built.n; i++) { const oi = idx.get(Math.round(p.built.V[i*2]) + ',' + Math.round(p.built.V[i*2+1])); let t = 0;
      if (oi !== undefined) for (const [kk, v] of w.perVertex[oi]) if (remap[kk] >= 0) { Wd[i*nb + remap[kk]] += v; t += v; }
      if (t > 1e-6) for (let j = 0; j < nb; j++) Wd[i*nb + j] /= t; else for (let j = 0; j < anb; j++) { const kk = list.indexOf(p.built.auto.list[j]); if (kk >= 0) Wd[i*nb + kk] = p.built.auto.W[i*anb + j]; } }
    p.built.skin = { list, W: Wd }; p.painted = true; nw++;
  });
  readPose(s); renderPanel(); draw(); dirty = false; $('saved').textContent = 'Opened';
  return `Opened <b>${esc(P.name)}</b>: ${P.parts.length} layers, ${P.bones.length} bones${nw ? `, hand-painted weights on ${nw}` : ''}.`;
}
function readPose(s) { pose = {}; const a = s.animations && (s.animations.pose || Object.values(s.animations)[0]);
  if (a) for (const [bn, tr] of Object.entries(a.bones || {})) pose[bn] = { rotation: tr.rotation ? tr.rotation[0].value : 0, scale: tr.scale ? tr.scale[0].value : [1, 1], translate: tr.translate ? tr.translate[0].value : [0, 0] }; }
function exportSpec(withTextures) {
  const J = P.joints, r2 = v => Math.round(v * 100) / 100, W = P.W, H = P.H, tracks = {};
  for (const b of P.bones) { const p = pose[b.name]; if (!p) continue; const t = {};
    if (p.rotation) t.rotation = [{ frame: 0, value: r2(p.rotation) }];
    if (p.scale && (Math.abs(p.scale[0] - 1) > 1e-3 || Math.abs(p.scale[1] - 1) > 1e-3)) t.scale = [{ frame: 0, value: p.scale.map(v => Math.round(v * 1000) / 1000) }];
    if (p.translate && (p.translate[0] || p.translate[1])) t.translate = [{ frame: 0, value: p.translate.map(r2) }];
    if (Object.keys(t).length) tracks[b.name] = t; }
  return {
    format: 'rig-studio-project', version: 5,
    meta: { name: P.name, canvas: { width: W, height: H }, units: 'canvas pixels, origin top-left, +y down', savedAt: new Date().toISOString(),
      restPose: 'Joint positions are the bind (rest) pose; the image, layer masks and meshes are authored in it.',
      sides: 'R = character right = screen left = near side (green). L = far side (blue). C = centre (pink).' },
    conventions: {
      bones: 'rotation is local, degrees, clockwise positive (+y down); scale stretches along the bone and is not inherited; translate is in the parent space.',
      transforms: 'world = base * T(translate) * T(head) * R(rot) * T(-head); geo = world * T(head) * R(phi) * S(s) * R(-phi) * T(-head), phi = rest bone angle; child base = T(geo_p(head) - world_p(head)) * world_p.',
      skinning: 'vertex = sum_k w_k * geo[bone_k] * restVertex (linear blend skinning); vertices are canvas pixels in the rest pose.',
      layers: 'labels: PNG whose red channel = layer index + 1 (0 = not part of the character). layers are listed back to front. under = extra area a layer keeps hidden behind the layers in front of it.',
      texture: 'textureRect = [x, y, w, h] in canvas pixels; uv = (vertex - rect.xy) / rect.wh; textures are straight alpha.' },
    image: { width: W, height: H, src: imageURI() },
    labels: maskURI(i => P.labels[i], W, H),
    settings: { meshSpacing: P.spacing }, editor: { step },
    joints: Object.fromEntries(Object.entries(J).map(([k, v]) => [k, v.map(r2)])),
    bones: P.bones.map(b => ({ name: b.name, parent: b.parent, head: b.head, tail: b.tail, side: b.side, connected: !!b.connected, ik: !!b.ik, length: r2(Math.hypot(J[b.tail][0] - J[b.head][0], J[b.tail][1] - J[b.head][1])) })),
    drawOrder: P.parts.map(p => p.name),
    layers: P.parts.map((p, k) => {
      const b = p.built, o = { name: p.name, z: k, label: k + 1, color: p.color, visible: p.visible, bonesAuto: p.bonesAuto, bones: p.bones, parentInfluence: p.parentInfluence, underRadius: p.underRadius };
      if (p.under) { let x0 = W, y0 = H, x1 = -1, y1 = -1; for (let i = 0; i < W * H; i++) if (p.under[i]) { const xx = i % W, yy = (i / W) | 0; if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (yy < y0) y0 = yy; if (yy > y1) y1 = yy; }
        if (x1 >= 0) { const w = x1 - x0 + 1, h = y1 - y0 + 1; o.under = { rect: [x0, y0, w, h], mask: maskURI(i => p.under[(y0 + ((i / w) | 0)) * W + x0 + i % w] ? 255 : 0, w, h) }; } }
      if (!b) return o;
      const nb = b.skin.list.length, V = [], tri = []; for (let i = 0; i < b.n; i++) V.push([b.V[i*2], b.V[i*2+1]]); for (let t = 0; t < b.tris.length; t += 3) tri.push([b.tris[t], b.tris[t+1], b.tris[t+2]]);
      o.binding = nb <= 1 ? 'rigid' : 'skinned'; o.textureRect = b.rect; if (withTextures) o.texture = b.canvas.toDataURL('image/png');
      o.mesh = { vertices: V, triangles: tri };
      o.weights = { bones: b.skin.list, painted: p.painted, format: 'perVertex[i] = [[index into weights.bones, weight], ...]; weights sum to 1',
        perVertex: Array.from({ length: b.n }, (_, i) => { const e = []; let t = 0; for (let kk = 0; kk < nb; kk++) { const w = b.skin.W[i*nb + kk]; if (w > 0.001) { e.push([kk, w]); t += w; } } return e.map(([kk, w]) => [kk, Math.round(w / t * 1000) / 1000]); }) };
      return o;
    }),
    animations: { pose: { fps: 25, frameCount: 1, loop: false, interpolation: 'catmullRom', bones: tracks } },
  };
}
const safeName = s => (s || 'character').replace(/[^\p{L}\p{N} ._-]+/gu, '').trim().replace(/\s+/g, '-') || 'character';
function download(text, name) { const url = URL.createObjectURL(new Blob([text], { type: 'application/json' })), a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000); }
function saveProject(engine) {
  if (!P) return; const s = JSON.stringify(exportSpec(engine)), name = safeName(P.name) + (engine ? '.engine.json' : '.rig.json'); download(s, name);
  dirty = false; $('saved').textContent = 'Saved'; toast(`${engine ? 'Exported' : 'Saved'} <b>${esc(name)}</b> (${(s.length / 1048576).toFixed(1)} MB). ${engine ? 'Includes each layer as an image.' : 'Open it here any time; the image is inside.'}`);
}
async function openFile(f) {
  if (!f) return;
  try {
    if (/^image\//.test(f.type) || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name)) { if (P && dirty && !confirm('Start a new project from this image? Unsaved changes to the current one will be lost (it is still autosaved in this browser).')) return; await newFromImage(f); }
    else { const s = JSON.parse(await f.text()); const m = await openProject(s, f.name); toast(m); }
  } catch (e) { toast('Could not open that file: ' + esc(e.message), null, null, 7000); }
}
$('openB').onclick = () => $('anyIn').click(); $('mOpen').onclick = () => { closeMenu(); $('anyIn').click(); };
$('anyIn').onchange = e => { openFile(e.target.files[0]); e.target.value = ''; };
$('imgIn').onchange = e => { openFile(e.target.files[0]); e.target.value = ''; };
$('projIn').onchange = e => { openFile(e.target.files[0]); e.target.value = ''; };
$('mNewImg').onclick = () => { closeMenu(); const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/*'; i.onchange = () => openFile(i.files[0]); i.click(); };
const loadExample = async () => { closeMenu(); if (P && dirty && !confirm('Open the bunny example? Unsaved changes will be lost (they are still autosaved in this browser).')) return;
  try { step = 'layers'; const m = await openProject({ ...EXAMPLE, editor: undefined }, 'bunny'); toast(m + ' Have a look around, then try step 4, Pose.', null, null, 6000); } catch (e) { toast('Could not open the example: ' + esc(e.message)); } };
$('exampleB').onclick = loadExample; $('mExample').onclick = loadExample;
$('saveB').onclick = () => saveProject(false); $('mSave').onclick = () => { closeMenu(); saveProject(false); }; $('mExport').onclick = () => { closeMenu(); saveProject(true); };
$('mCopy').onclick = () => { closeMenu(); if (!P) return; const s = JSON.stringify(exportSpec(false)); navigator.clipboard.writeText(s).then(() => toast('Copied the project JSON.'), () => toast('Copying was blocked by the browser; use Save instead.')); };
$('projName').onchange = () => { if (!P) return; P.name = $('projName').value.trim() || 'Untitled'; $('projName').value = P.name; markDirty(); };
document.querySelectorAll('.step').forEach(b => b.onclick = () => setStep(b.dataset.step));
$('undoB').onclick = doUndo; $('redoB').onclick = doRedo;
function closeMenu() { $('menu').hidden = true; $('moreB').setAttribute('aria-expanded', 'false'); }
$('moreB').onclick = e => { e.stopPropagation(); const m = $('menu'); m.hidden = !m.hidden; $('moreB').setAttribute('aria-expanded', String(!m.hidden)); if (!m.hidden) m.querySelector('button').focus(); };
document.addEventListener('click', e => { if (!e.target.closest('#menu') && !e.target.closest('#moreB')) closeMenu(); });
$('menu').addEventListener('keydown', e => { const items = [...$('menu').querySelectorAll('button')], i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); } if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); } if (e.key === 'Escape') { closeMenu(); $('moreB').focus(); } });
function openHelp() { $('help').hidden = false; $('helpX').focus(); } function closeHelp() { $('help').hidden = true; }
$('helpB').onclick = openHelp; $('mHelp').onclick = () => { closeMenu(); openHelp(); }; $('helpX').onclick = closeHelp; $('help').onclick = e => { if (e.target === $('help')) closeHelp(); };
// drag & drop anywhere
let dragDepth = 0;
window.addEventListener('dragenter', e => { if (e.dataTransfer.types.includes('Files')) { dragDepth++; $('drop').style.display = 'grid'; } });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('drop').style.display = 'none'; } });
window.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
window.addEventListener('drop', e => { if (!e.dataTransfer.files.length) return; e.preventDefault(); dragDepth = 0; $('drop').style.display = 'none'; openFile(e.dataTransfer.files[0]); });

// ================= autosave (this browser only) =================
let asTimer = 0;
function scheduleAutosave() { clearTimeout(asTimer); asTimer = setTimeout(async () => { if (!P || stroke || wpaint || drag) return scheduleAutosave();
  try { await idbSet('last', { at: Date.now(), name: P.name, json: JSON.stringify(exportSpec(false)) }); if (dirty) $('saved').textContent = 'Autosaved in this browser'; } catch (e) { /* storage unavailable: autosave is best-effort */ } }, 2500); }
(async () => { try { const v = await idbGet('last'); if (v && v.json) { const when = new Date(v.at); $('restoreB').hidden = false;
  $('restoreT').textContent = `Continue “${v.name}” (${when.toLocaleDateString()} ${when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`;
  $('restoreB').onclick = async () => { try { const m = await openProject(JSON.parse(v.json), v.name); toast(m); } catch (e) { toast('Could not restore: ' + esc(e.message)); } }; } } catch (e) {} })();

// ================= boot =================
if (gl) initGL(); else toast('WebGL is not available in this browser, so the character cannot be drawn.', null, null, 15000);
window.__rig = { get P() { return P; }, get pose() { return pose; }, set pose(p) { pose = p; draw(); }, exportSpec, openProject, buildAll, setStep, setTool, drawNow,
  get selBone() { return selBone; }, set selBone(b) { selBone = b; renderPanel(); renderCtx(); draw(); }, get selPart() { return selPart; }, set selPart(k) { selPart = k; ovPaint(0, 0, P.W, P.H); renderPanel(); renderCtx(); draw(); }, view: () => view };
