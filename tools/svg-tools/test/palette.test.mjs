import assert from 'node:assert/strict';
import test from 'node:test';
import { fromHex, fromHsv, missingColor, readHex, sampleColors, suggestPalettes, toHex, toHsv, toLab, toRgb } from '../src/palette.js';

// Four flat stripes, 20 pixels each.
const stripes = ['#1b4d89', '#ed553b', '#f2b134', '#ffffff'];
const width = 80, height = 40;
const data = new Uint8ClampedArray(width * height * 4);
for (let i = 0; i < width * height; i++) {
  data.set([...fromHex(stripes[Math.floor((i % width) / 20)]), 255], i * 4);
}

test('colors survive the trip through CIELAB', () => {
  for (const hex of [...stripes, '#000000', '#00ff00', '#123456']) assert.equal(toHex(toRgb(toLab(fromHex(hex)))), hex);
});

test('hex codes are read in the forms people type', () => {
  assert.equal(readHex(' F80 '), '#ff8800');
  assert.equal(readHex('#1B4D89'), '#1b4d89');
  for (const text of ['', '#12', 'red', '#1234567']) assert.equal(readHex(text), null);
});

test('suggestions grow by one color and stop at the colors that exist', () => {
  const palettes = suggestPalettes(sampleColors({ data, width, height }));
  assert.deepEqual(palettes.map((palette) => palette.length), [2, 3, 4]);
  assert.deepEqual([...palettes.at(-1)].sort(), [...stripes].sort());
});

test('adding a color offers one the palette lacks', () => {
  const samples = sampleColors({ data, width, height });
  assert.equal(missingColor(samples, ['#1b4d89', '#f2b134', '#ffffff']), '#ed553b');
});

test('empty and single-color pictures do not break suggestions', () => {
  const clear = sampleColors({ data: new Uint8ClampedArray(400), width: 10, height: 10 });
  assert.deepEqual(suggestPalettes(clear), []);
  assert.equal(missingColor(clear, ['#000000']), '#808080');
  const flat = sampleColors({ data: new Uint8ClampedArray(400).fill(255), width: 10, height: 10 });
  assert.deepEqual(suggestPalettes(flat), []);
});

test('colors survive the trip through the color mixer', () => {
  for (const hex of [...stripes, '#000000', '#00ff00', '#ff00fe', '#123456']) assert.equal(toHex(fromHsv(toHsv(fromHex(hex)))), hex);
});
