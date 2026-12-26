import assert from 'node:assert/strict';
import test from 'node:test';
import { colorOf, group, inside, readDoc, recolor, remove, rename, sameColor, ungroup, withGroups, writeSvg } from '../src/edit.js';

// Four tiles written the way the engine writes them: neighbours share an edge, once each way.
//   red | blue      0-10, 10-20 across, 0-10 down; the edge between them is a curve
//   red | green     10-20 down
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="20" height="20" preserveAspectRatio="none">
<defs>
</defs>
<g fill="none" stroke-width="1.5">
</g>
<path fill="#e00" d="M0 0l10 0c3 3 3 7 0 10l-10 0l0-10z"/>
<path fill="#00e" d="M10 0l10 0l0 10l-10 0c3-3 3-7 0-10z"/>
<path fill="#e00" d="M0 10l10 0l0 10l-10 0l0-10z"/>
<path fill="#0a0a0b" d="M10 10l10 0l0 10l-10 0l0-10z"/>
</svg>
`;
const paths = (text) => [...text.matchAll(/<path fill="([^"]+)" d="([^"]+)"([^>]*)\/>/g)].map(([, fill, d, rest]) => ({ fill, d, rest }));
const total = (state) => state.shapes.reduce((sum, shape) => sum + shape.area, 0);

test('nothing is lost by reading and writing', () => {
  const doc = readDoc(svg), out = writeSvg(doc, doc.first);
  assert.deepEqual(paths(out).map((p) => p.d).sort(), paths(svg).map((p) => p.d).sort());
  assert.equal(total(doc.first), 400);
  assert.deepEqual(readDoc(out).first.shapes.map((s) => s.area).sort(), doc.first.shapes.map((s) => s.area).sort());
});

test('grouping one color makes one path without the shared edge', () => {
  const doc = readDoc(svg), red = sameColor(doc, doc.first, doc.first.shapes[0]);
  assert.equal(red.length, 2);
  const { state, picked } = group(doc, doc.first, red);
  assert.equal(picked.length, 1);
  assert.equal(picked[0].loops.length, 1);
  assert.equal(picked[0].loops[0].length, 6);
  assert.equal(total(state), 400);
  const made = paths(writeSvg(doc, state)).filter((p) => p.fill === '#e00');
  assert.equal(made.length, 1);
  assert.match(made[0].rest, / id="Group-1"/);
});

test('shapes that do not touch still become one path', () => {
  const doc = readDoc(svg), [red, , , black] = doc.first.shapes;
  const start = recolor(doc, doc.first, [black], '#ee0000').state;
  const { picked } = group(doc, start, [red, start.shapes[3]]);
  assert.equal(picked.length, 1);
  assert.equal(picked[0].loops.flat().length, 8);
});

test('a group of several colors keeps them until it is given one', () => {
  const doc = readDoc(svg), grouped = group(doc, doc.first, doc.first.shapes);
  assert.equal(grouped.picked.length, 3);
  assert.match(writeSvg(doc, grouped.state), /<g id="Group-1">\n(<path fill=[^\n]+\n){3}<\/g>/);
  const one = recolor(doc, grouped.state, grouped.picked, '#ffffff');
  assert.equal(one.picked.length, 1);
  assert.equal(one.picked[0].area, 400);
  assert.equal(paths(writeSvg(doc, one.state)).length, 1);
});

test('ungrouping brings the pieces back, regrouping included', () => {
  const doc = readDoc(svg), [a, b, c] = doc.first.shapes;
  const once = group(doc, doc.first, [a, c]);
  const twice = group(doc, once.state, [...once.picked, once.state.shapes.find((s) => s.paint === b.paint)]);
  assert.equal(twice.state.groups.length, 1);
  const { state, picked } = ungroup(twice.state, twice.picked);
  assert.equal(picked.length, 3);
  assert.equal(state.groups.length, 0);
  assert.deepEqual(state.shapes.map((s) => s.d).sort(), doc.first.shapes.map((s) => s.d).sort());
});

test('selection follows groups, boxes and color distance', () => {
  const doc = readDoc(svg), { state, picked } = group(doc, doc.first, doc.first.shapes.slice(1, 3));
  assert.equal(withGroups(state, [picked[0]]).length, 2);
  assert.equal(inside(doc.first, [-1, -1, 21, 11]).length, 2);
  const near = recolor(doc, doc.first, [doc.first.shapes[0]], '#101012').state;
  assert.equal(sameColor(doc, near, near.shapes[0]).length, 1);
  assert.equal(sameColor(doc, near, near.shapes[0], 5).length, 2);
  assert.equal(colorOf(doc, near.shapes[1]), '#0000ee');
});

test('removing leaves a hole, and old states never change', () => {
  const doc = readDoc(svg), before = writeSvg(doc, doc.first), { state } = remove(doc.first, [doc.first.shapes[1]]);
  assert.equal(state.cut, true);
  assert.equal(paths(writeSvg(doc, state)).length, 3);
  assert.equal(writeSvg(doc, doc.first), before);
});

test('group names become safe, unique ids', () => {
  const doc = readDoc(svg); let { state } = group(doc, doc.first, [doc.first.shapes[0]]);
  ({ state } = group(doc, state, [state.shapes.find((s) => s.group === null)]));
  for (const g of state.groups) state = rename(state, g.id, ' 1 "Big" <beak> ');
  assert.deepEqual([...writeSvg(doc, state).matchAll(/ id="([^"]+)"/g)].map((m) => m[1]), ['Big-beak', 'Big-beak-2']);
});

test('a color selection becomes one shape, whichever shape it grew from', () => {
  const doc = readDoc(svg);
  let state = doc.first;                   // three greys, the outer two too far apart to match each other
  for (const [i, hex] of [[0, '#606060'], [1, '#707070'], [2, '#808080']]) ({ state } = recolor(doc, state, [state.shapes[i]], hex));
  const seed = state.shapes[1], list = sameColor(doc, state, seed, 8);
  assert.equal(list.length, 3);
  assert.equal(group(doc, state, list, 8, seed).picked.length, 1);
});
