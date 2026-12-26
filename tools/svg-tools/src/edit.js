// Editing a traced SVG: select, group, recolor, remove.  Pure functions: no page, no engine.
//
// The engine writes neighbours with exactly the same curve between them, once in each
// direction.  So joining shapes needs no geometry: a curve that is passed both ways lies
// inside the union and cancels, and what is left is the outline, to the last digit.
//
// Grouping merges whatever can merge without changing the look: shapes in the same group with
// the same solid color and opacity, touching or not, become one path.  Traced shapes tile the
// picture and never overlap, so no color can lie between two others and drawing order is free.

import { fromHex, toLab } from './palette.js';

const full = hex => hex.length === 4 ? '#' + [...hex.slice(1)].map(c => c + c).join('') : hex;
const short = hex => hex[1] === hex[2] && hex[3] === hex[4] && hex[5] === hex[6] ? `#${hex[1]}${hex[3]}${hex[5]}` : hex;   // as the engine writes it

/* ------------------------------------------------------------------ reading */
// A doc holds what never changes: every curve once, in tenths, and the gradients.
// A state holds the shapes and groups. States are never altered, only replaced, so undo keeps old ones.
//   shape {loops, d, box, area, paint, alpha, group, parts}   loops: signed curve numbers from 1; minus runs backwards
//   group {id, name, hidden, parent}         parent: the group it sits in, or null
export function readDoc(svg) {
  const [, open, line] = svg.match(/^(<svg [^>]*>)[\s\S]*?stroke-width="([\d.]+)"/);
  const doc = {open, line, byColor: svg.includes('\n<g>\n'), gradients: {}, colors: {}, curves: [], first: null};
  const known = new Map(), shapes = [];
  const curve = p => {                     // eight numbers -> signed number of that curve
    const [ax, ay, bx, by, cx, cy, ex, ey] = p, back = ax - ex || ay - ey || bx - cx || by - cy;
    const key = back > 0 ? `${ex},${ey},${cx},${cy},${bx},${by},${ax},${ay}` : p.join();
    let n = known.get(key);
    if (!n) { doc.curves.push(back > 0 ? [ex, ey, cx, cy, bx, by, ax, ay] : p); known.set(key, n = doc.curves.length); }
    return back > 0 ? -n : n;
  };
  for (const row of svg.split('\n')) {
    const g = row.match(/^<linearGradient id="([^"]+)".*?stop-color="([^"]+)".*?stop-color="([^"]+)"/);
    if (g) {
      const [a, b] = [g[2], g[3]].map(c => fromHex(full(c))), url = `url(#${g[1]})`;
      doc.gradients[url] = row; doc.colors[url] = '#' + a.map((v, i) => Math.round((v + b[i]) / 2).toString(16).padStart(2, '0')).join(''); continue;
    }
    const p = row.match(/^<path fill="([^"]+)" d="([^"]*)"(?: fill-opacity="([^"]+)")?/); if (!p) continue;
    const loops = [];
    for (const part of p[2].split('M').slice(1)) {
      const loop = []; let x = 0, y = 0, x0 = 0, y0 = 0;
      for (const [, letter, text] of ('M' + part).matchAll(/([Mlc])([^Mlcz]*)/g)) {
        const n = (text.match(/-?(?:\d+\.?\d*|\.\d+)/g) || []).map(v => Math.round(v * 10));
        if (letter === 'M') { [x, y] = [x0, y0] = n; continue; }
        const [ex, ey] = [x + n.at(-2), y + n.at(-1)];
        loop.push(curve(letter === 'l' ? [x, y, x, y, ex, ey, ex, ey] : [x, y, x + n[0], y + n[1], x + n[2], y + n[3], ex, ey])); [x, y] = [ex, ey];
      }
      if (x !== x0 || y !== y0) loop.push(curve([x, y, x, y, x0, y0, x0, y0]));
      if (loop.length) loops.push(loop);
    }
    shapes.push(measured(doc, {loops, d: p[2], paint: p[1], alpha: +(p[3] ?? 1), group: null, parts: null}));
  }
  doc.first = {shapes, groups: [], cut: false};
  return doc;
}
const points = (doc, n) => { const c = doc.curves[Math.abs(n) - 1]; return n > 0 ? c : [c[6], c[7], c[4], c[5], c[2], c[3], c[0], c[1]]; };
function measured(doc, shape) {            // exact area under the curves, and a box around their handles
  let area = 0, l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
  for (const loop of shape.loops) for (const n of loop) {
    const [x0, y0, x1, y1, x2, y2, x3, y3] = points(doc, n);
    area += x0 * (6 * y1 + 3 * y2 + y3) + 3 * (x1 * (y2 + y3 - 2 * y0) - x2 * (y0 + y1 - 2 * y3)) - x3 * (y0 + 3 * y1 + 6 * y2);
    l = Math.min(l, x0, x1, x2); r = Math.max(r, x0, x1, x2); t = Math.min(t, y0, y1, y2); b = Math.max(b, y0, y1, y2);
  }
  return {...shape, area: Math.abs(area) / 2000, box: [l / 10, t / 10, r / 10, b / 10]};
}

/* ------------------------------------------------------------------ writing */
const num = (v, first) => { const s = (Math.abs(v) / 10).toString().replace(/^0\./, '.'); return v < 0 ? '-' + s : first ? s : ' ' + s; };
const row = (letter, values) => letter + values.map((v, i) => num(v, !i)).join('');
function step(doc, n) {                    // one curve as text, a line where it is straight to a tenth
  const [ax, ay, bx, by, cx, cy, ex, ey] = points(doc, n), dx = ex - ax, dy = ey - ay, long = Math.hypot(dx, dy);
  const off = long && Math.max(Math.abs(dx * (by - ay) - dy * (bx - ax)), Math.abs(dx * (cy - ay) - dy * (cx - ax))) / long;
  if (long && off < 1) return row('l', [dx, dy]);
  return long || bx !== ax || by !== ay ? row('c', [bx - ax, by - ay, cx - ax, cy - ay, dx, dy]) : '';
}
const outline = (doc, loops) => loops.map(loop => row('M', points(doc, loop[0]).slice(0, 2)) + loop.map(n => step(doc, n)).join('') + 'z').join('');

const attr = text => text.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
export function writeSvg(doc, state) {
  const {shapes, groups} = shown(state), root = {list: []}, nodes = new Map(groups.map(g => [g.id, {g, list: []}]));
  for (const node of nodes.values()) (nodes.get(node.g.parent) || root).list.push(node);
  for (const s of shapes) {
    let into = nodes.get(s.group);
    if (!into) {                           // loose shapes keep the engine's layout: with a palette, one plain <g> per color
      const key = doc.byColor ? `${s.paint} ${s.alpha}` : null; into = key ? nodes.get(key) : root;
      if (!into) { nodes.set(key, into = {list: []}); root.list.push(into); }
    }
    into.list.push(s);
  }
  const order = [];
  const weigh = node => { if (node.list) node.area = node.list.reduce((sum, n) => sum + weigh(n), 0); return node.area; };
  const sort = node => { if (!node.list) { order.push(node); return; } node.list.sort((p, q) => q.area - p.area).forEach(sort); };
  weigh(root); sort(root);

  // Under the shapes, the lower of two neighbours also draws their shared edge, so no seam shows.
  const ahead = new Int32Array(doc.curves.length + 1).fill(-1), behind = ahead.slice(), under = [];
  order.forEach((s, i) => { for (const loop of s.loops) for (const n of loop) (n > 0 ? ahead : behind)[Math.abs(n)] = i; });
  order.forEach((s, i) => {
    if (s.alpha < 1) return;
    let d = '';
    for (const loop of s.loops) { let on = false; for (const n of loop) {
      const other = n > 0 ? behind[n] : ahead[-n], want = other > i && order[other].alpha === 1;
      if (want) d += (on ? '' : row('M', points(doc, n).slice(0, 2))) + step(doc, n);
      on = want;
    } }
    if (d) under.push(`<path stroke="${s.paint}" d="${d}"${nodes.get(s.group)?.g ? ` data-seam="${attr(nodes.get(s.group).g.name)}"` : ''}/>\n`);
  });

  const taken = new Set(Object.values(doc.gradients).map(g => g.match(/id="([^"]+)"/)[1]));
  const name = text => {                   // layer names in other editors come from ids, which hold no spaces and never repeat
    const stem = text.trim().replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[^\p{L}_]+|-+$/gu, '') || 'group'; let id = stem;
    for (let i = 2; taken.has(id); i++) id = `${stem}-${i}`;
    taken.add(id); return ` id="${id}"`;
  };
  // everything directly in a group, shapes and subgroups alike, carries the group's name as data-id
  const print = (node, tag = '') => {
    if (!node.list) return `<path fill="${node.paint}" d="${node.d}"${node.alpha < 1 ? ` fill-opacity="${node.alpha}"` : ''}${tag}/>\n`;
    if (!node.list.length) return '';
    return `<g${node.g ? name(node.g.name) : ''}${tag}>\n${node.list.map(n => print(n, node.g ? ` data-id="${attr(node.g.name)}"` : '')).join('')}</g>\n`;
  };
  const body = root.list.map(n => print(n));
  const used = new Set(shapes.map(s => s.paint)), defs = Object.keys(doc.gradients).filter(url => used.has(url)).map(url => doc.gradients[url] + '\n');
  return `${doc.open}\n<defs>\n${defs.join('')}</defs>\n<g fill="none" stroke-width="${doc.line}">\n${under.join('')}</g>\n${body.join('')}</svg>\n`;
}

/* ---------------------------------------------------------------- selecting */
const trees = new WeakMap(), views = new WeakMap();
function treeOf({groups}) {                // group id -> the ids from the outermost group down to it
  let tree = trees.get(groups); if (tree) return tree;
  const by = new Map(groups.map(g => [g.id, g])); trees.set(groups, tree = {by, chain: new Map()});
  for (const g of groups) { const ids = []; for (let up = g; up; up = by.get(up.parent)) ids.unshift(up.id); tree.chain.set(g.id, ids); }
  return tree;
}
export const chainOf = (state, id) => treeOf(state).chain.get(id) || [];
export const members = (state, id) => { const {chain} = treeOf(state); return state.shapes.filter(s => s.group !== null && chain.get(s.group).includes(id)); };
export const isAway = (state, id) => { const {by} = treeOf(state); return chainOf(state, id).some(up => by.get(up).hidden); };
export function shown(state) {             // the same state without its hidden groups
  if (!state.groups.some(g => g.hidden)) return state;
  if (!views.has(state)) { const away = new Set(state.groups.filter(g => isAway(state, g.id)).map(g => g.id)); views.set(state, {...state, shapes: state.shapes.filter(s => !away.has(s.group)), groups: state.groups.filter(g => !away.has(g.id))}); }
  return views.get(state);
}
// What a click on a shape means: its outermost group, or one level further in once a group has been entered.
export function unitOf(state, shape, entered = null) { const chain = chainOf(state, shape.group); return chain[chain.indexOf(entered) + 1] ?? null; }
export const colorOf = (doc, shape) => doc.colors[shape.paint] || full(shape.paint);
const labs = new Map();
const lab = hex => { if (!labs.has(hex)) labs.set(hex, toLab(fromHex(hex))); return labs.get(hex); };
function alike(doc, p, q, reach) {         // reach: distance in CIELAB; 0 wants the very same paint
  if (p.alpha !== q.alpha) return false;
  if (p.paint === q.paint) return true;
  if (!reach) return false;
  const a = lab(colorOf(doc, p)), b = lab(colorOf(doc, q));
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= reach;
}
export const sameColor = (doc, state, shape, reach = 0) => state.shapes.filter(s => alike(doc, shape, s, reach));
export function withGroups(state, list, entered = null) {   // shapes grow to the groups a click on them would take
  const picked = new Set(list), ids = new Set(list.map(s => unitOf(state, s, entered)).filter(id => id !== null));
  return state.shapes.filter(s => picked.has(s) || (s.group !== null && chainOf(state, s.group).some(id => ids.has(id))));
}
function wholeGroups(state, picked) {      // the outermost groups that lie entirely in the selection
  const partly = new Set(state.shapes.filter(s => !picked.has(s)).flatMap(s => chainOf(state, s.group)));
  return state.groups.filter(g => !partly.has(g.id) && (g.parent === null || partly.has(g.parent)));
}
export const inside = (state, [l, t, r, b]) => state.shapes.filter(({box}) => box[0] >= l && box[1] >= t && box[2] <= r && box[3] <= b);

/* ------------------------------------------------------------------ changing */
// Each change takes a state and a list of its shapes, and returns {state, picked}.
function join(doc, list) {                 // one shape from several, in the paint of the first
  if (list.length === 1) return list[0];
  const net = new Map(), from = new Map(), loops = [];
  for (const s of list) for (const loop of s.loops) for (const n of loop) net.set(Math.abs(n), (net.get(Math.abs(n)) || 0) + Math.sign(n));
  const spot = (x, y) => x * 2 ** 24 + y;
  for (const [n, k] of net) for (let i = Math.abs(k); i > 0; i--) {
    const m = n * Math.sign(k), [x, y] = points(doc, m), at = spot(x, y);
    from.has(at) ? from.get(at).push(m) : from.set(at, [m]);
  }
  for (const [start, waiting] of from) while (waiting.length) {
    const loop = []; let at = start;
    do { const n = from.get(at).pop(), p = points(doc, n); loop.push(n); at = spot(p[6], p[7]); } while (at !== start);
    loops.push(loop);
  }
  return measured(doc, {...list[0], loops, d: outline(doc, loops), parts: list.flatMap(s => s.parts || [s])});
}
function tidy(doc, state, id) {            // inside a group, one color is one shape
  const heaps = new Map();
  for (const s of state.shapes.filter(s => s.group === id).sort((p, q) => q.area - p.area)) {
    const key = `${s.paint} ${s.alpha}`; heaps.has(key) ? heaps.get(key).push(s) : heaps.set(key, [s]);
  }
  return {...state, shapes: [...state.shapes.filter(s => s.group !== id), ...[...heaps.values()].map(h => join(doc, h))]};
}
function prune(state) {                    // groups left with nothing in them go
  const used = new Set(state.shapes.flatMap(s => chainOf(state, s.group))); return {...state, groups: state.groups.filter(g => used.has(g.id))};
}

export const canGroup = (state, list) => { const picked = new Set(list), whole = wholeGroups(state, picked); return !!list.length && (whole.length !== 1 || members(state, whole[0].id).length < picked.size); };
export function group(doc, state, list) {  // whole groups become subgroups; a single one takes in the loose shapes instead
  if (!canGroup(state, list)) return {state, picked: list, id: null};
  const picked = new Set(list), whole = wholeGroups(state, picked), within = new Set(whole.flatMap(g => members(state, g.id))), loose = new Set(list.filter(s => !within.has(s)));
  let id = whole[0]?.id, {groups} = state;
  if (whole.length !== 1) {
    const homes = new Set([...whole.map(g => g.parent), ...[...loose].map(s => s.group)]), parent = homes.size === 1 ? [...homes][0] : null, names = new Set(groups.map(g => g.name));
    let n = 1; while (names.has(`Group ${n}`)) n++;
    id = 1 + Math.max(0, ...groups.map(g => g.id));
    groups = [...groups.map(g => whole.includes(g) ? {...g, parent: id} : g), {id, name: `Group ${n}`, hidden: false, parent}];
  }
  const done = prune(tidy(doc, {...state, groups, shapes: state.shapes.map(s => loose.has(s) ? {...s, group: id} : s)}, id));
  return {state: done, picked: members(done, id), id};
}
export function ungroup(doc, state, list) {   // one level: subgroups move out, merged shapes come apart again
  const whole = wholeGroups(state, new Set(list)), {by} = treeOf(state), gone = new Map((whole.length ? whole : [...new Set(list.map(s => s.group))].filter(id => id !== null).map(id => by.get(id))).map(g => [g.id, g.parent]));
  const up = id => { while (gone.has(id)) id = gone.get(id); return id; }, out = new Set(), homes = new Set();
  const shapes = state.shapes.flatMap(s => {
    if (!gone.has(s.group)) { if (chainOf(state, s.group).some(id => gone.has(id))) out.add(s); return [s]; }
    const home = up(s.group), parts = (s.parts || [s]).map(p => ({...p, group: home}));
    if (home === null) for (const p of parts) out.add(p); else homes.add(home);
    return parts;
  });
  let next = {...state, shapes, groups: state.groups.filter(g => !gone.has(g.id)).map(g => gone.has(g.parent) ? {...g, parent: up(g.parent)} : g)};
  for (const home of homes) { next = tidy(doc, next, home); for (const s of members(next, home)) out.add(s); }
  next = prune(next); return {state: next, picked: next.shapes.filter(s => out.has(s))};
}
export function recolor(doc, state, list, hex) {
  const chosen = new Set(list), paint = short(hex), marked = new Set();
  let next = {...state, shapes: state.shapes.map(s => {
    if (!chosen.has(s)) return s;
    const made = {...s, paint, parts: s.parts && s.parts.map(p => ({...p, paint}))}; marked.add(made); return made;
  })};
  for (const id of new Set(list.map(s => s.group))) {
    if (id === null) continue;
    next = tidy(doc, next, id); for (const s of next.shapes) if (s.group === id && s.paint === paint) marked.add(s);
  }
  return {state: next, picked: next.shapes.filter(s => marked.has(s))};
}
export function remove(state, list) {
  const gone = new Set(list); return {state: prune({...state, cut: true, shapes: state.shapes.filter(s => !gone.has(s))}), picked: []};
}
export const pieces = list => list.reduce((n, s) => n + (s.parts?.length || 1), 0);
export const setHidden = (state, id, hidden) => ({...state, groups: state.groups.map(g => g.id === id ? {...g, hidden} : g)});
export const rename = (state, id, name) => ({...state, groups: state.groups.map(g => g.id === id ? {...g, name} : g)});
