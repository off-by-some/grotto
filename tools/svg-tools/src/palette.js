// Palettes suggested from a picture.  Pure functions: no page, no engine.

export const MIN_COLORS = 2, MAX_SUGGESTED = 12, MAX_COLORS = 24;

const linear = Float32Array.from({length: 256}, (_, i) => (i /= 255) <= .04045 ? i / 12.92 : ((i + .055) / 1.055) ** 2.4);
const cube = t => t > .008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
const encode = v => 255 * (v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055);
const uncube = t => t ** 3 > .008856 ? t ** 3 : (t - 16 / 116) / 7.787;

export function toLab([r, g, b]) {
  const R = linear[r], G = linear[g], B = linear[b];
  const x = cube((.412453 * R + .357580 * G + .180423 * B) / .950456), y = cube(.212671 * R + .715160 * G + .072169 * B), z = cube((.019334 * R + .119193 * G + .950227 * B) / 1.088754);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
export function toRgb([l, a, b]) {
  const y = (l + 16) / 116, X = uncube(y + a / 500) * .950456, Y = uncube(y), Z = uncube(y - b / 200) * 1.088754;
  return [3.240479 * X - 1.537150 * Y - .498535 * Z, -.969256 * X + 1.875992 * Y + .041556 * Z, .055648 * X - .204043 * Y + 1.057311 * Z]
    .map(v => Math.round(Math.min(Math.max(encode(Math.max(v, 0)), 0), 255)));
}
export const toHex = rgb => '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('');
export const fromHex = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
export function readHex(text) {            // "F80", "#ff8800" -> "#ff8800"; anything else -> null
  const m = text.trim().match(/^#?([\da-f]{3}|[\da-f]{6})$/i);
  return m && '#' + (m[1].length === 3 ? [...m[1]].map(c => c + c).join('') : m[1]).toLowerCase();
}
export function toHsv([r, g, b]) {         // hue in degrees, the others 0 to 1
  const top = Math.max(r, g, b), d = top - Math.min(r, g, b);
  const h = !d ? 0 : top === r ? (g - b) / d : top === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, top && d / top, top / 255];
}
export const fromHsv = ([h, s, v]) => [5, 3, 1].map(n => { const k = (n + h / 60) % 6; return Math.round(255 * v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)))); });
const gap = (p, q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;

// A few hundred representative colours with their weight.  Flat areas count most, because
// blurry edges hold in-between colours nobody chose; roots keep small bright accents audible.
export function sampleColors({data, width, height}, about = 15e4) {
  const bins = new Map(), step = Math.max(1, Math.floor(Math.sqrt(width * height / about)));
  let total = 0;
  for (let y = 0; y < height - 1; y += step) for (let x = 0; x < width - 1; x += step) {
    const i = (y * width + x) * 4; if (data[i + 3] < 128) continue;
    let edge = 0; for (const j of [i + 4, i + width * 4]) for (let c = 0; c < 3; c++) edge = Math.max(edge, Math.abs(data[i + c] - data[j + c]));
    const w = 1 / (1 + (edge / 12) ** 4), key = data[i] >> 4 << 8 | data[i + 1] >> 4 << 4 | data[i + 2] >> 4;
    let b = bins.get(key); if (!b) bins.set(key, b = [0, 0, 0, 0]);
    total += w; b[0] += w; for (let c = 0; c < 3; c++) b[c + 1] += w * data[i + c];
  }
  return [...bins.values()].filter(b => b[0] > total * 1e-4).map(([w, r, g, b]) => ({w, lab: toLab([r / w, g / w, b / w].map(Math.round))}))
    .sort((a, b) => b.w - a.w).slice(0, 700).map(({w, lab}) => ({w: Math.sqrt(w), lab}));
}

// Ward clustering merges the cheapest pair until few remain, so each palette grows out of
// the one before; a short k-means pass then settles every size on its own best colours.
export function suggestPalettes(samples, most = MAX_SUGGESTED) {
  let groups = samples.map(s => ({w: s.w, m: s.lab.slice()}));
  const price = (a, b) => a.w * b.w / (a.w + b.w) * gap(a.m, b.m), seeds = {};
  const nearest = a => { a.cost = Infinity; for (const b of groups) if (b !== a) { const c = price(a, b); if (c < a.cost) { a.cost = c; a.to = b; } } };
  groups.forEach(nearest);
  while (groups.length > 1) {
    if (groups.length <= most) seeds[groups.length] = groups.map(g => g.m.slice());
    const a = groups.reduce((p, q) => q.cost < p.cost ? q : p), b = a.to, w = a.w + b.w;
    a.m = a.m.map((v, c) => (v * a.w + b.m[c] * b.w) / w); a.w = w;
    groups = groups.filter(g => g !== b);
    for (const g of groups) if (g === a || g.to === a || g.to === b) nearest(g); else { const c = price(g, a); if (c < g.cost) { g.cost = c; g.to = a; } }
  }
  const out = [];
  for (let k = MIN_COLORS; seeds[k]; k++) {
    let centers = seeds[k];
    for (let pass = 0; pass < 8; pass++) {
      const sums = centers.map(() => [0, 0, 0, 0]);
      for (const {w, lab} of samples) { let best = 0; for (let i = 1; i < k; i++) if (gap(lab, centers[i]) < gap(lab, centers[best])) best = i; const s = sums[best]; s[3] += w; for (let c = 0; c < 3; c++) s[c] += w * lab[c]; }
      centers = centers.map((m, i) => sums[i][3] ? sums[i].slice(0, 3).map(v => v / sums[i][3]) : m);
    }
    const near = centers.some((p, i) => centers.some((q, j) => j < i && gap(p, q) < 16));
    if (near && k > MIN_COLORS) break;     // the picture has no more distinct colours to offer
    out.push(centers.sort((p, q) => p[0] - q[0]).map(m => toHex(toRgb(m))));
  }
  return out;
}

// The picture's most noticeable colour that the palette does not cover yet.
export function missingColor(samples, palette) {
  const have = palette.map(hex => toLab(fromHex(hex)));
  let best = null, score = -1;
  for (const {w, lab} of samples) { const s = w * Math.min(...have.map(p => gap(lab, p))); if (s > score) { score = s; best = lab; } }
  return best ? toHex(toRgb(best)) : '#808080';
}
