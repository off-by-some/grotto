import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const outputPath = fileURLToPath(new URL('../../../dist/svg-tools/index.html', import.meta.url));
const html = await readFile(outputPath, 'utf8');

test('build emits a self-contained page', () => {
  assert.match(html, /<title>Picture to vector<\/title>/);
  assert.equal(html.match(/url\("?data:font\/woff2;base64,/g)?.length, 2);
  assert.doesNotMatch(html, /<(?:script|img|link)\b[^>]+(?:src|href)=["']https?:\/\//i);
  assert.doesNotMatch(html, /<!-- (?:styles|script) -->/);
});

// A red square on white.
const size = 48;
const redSquare = new Uint8Array(size * size * 4).fill(255);
for (let y = 12; y < 36; y++) {
  for (let x = 12; x < 36; x++) redSquare.set([220, 30, 30], (y * size + x) * 4);
}

async function trace({ palette, labels } = {}) {
  // "AGFzbQ" is the WebAssembly magic number in base64.
  const wasm = Buffer.from(html.match(/"(AGFzbQ[A-Za-z0-9+/=]+)"/)[1], 'base64');
  const module = await WebAssembly.compile(wasm);
  const imports = {};
  for (const { module: name, name: field } of WebAssembly.Module.imports(module)) {
    (imports[name] ??= {})[field] = () => 0;
  }
  const engine = (await WebAssembly.instantiate(module, imports)).exports;
  engine._initialize();

  const put = (pointer, bytes) => new Uint8Array(engine.memory.buffer).set(bytes, pointer >>> 0);
  put(engine.input_ptr(redSquare.length), redSquare);
  if (palette) put(engine.palette_ptr(palette.length), palette.flat());
  if (labels) put(engine.labels_ptr(labels.length / 4), labels);
  const shapes = engine.run(size, size, 1, 1e6);
  const read = (pointer, length) => new Uint8Array(engine.memory.buffer, pointer >>> 0, length).slice();
  return {
    shapes,
    svg: new TextDecoder().decode(read(engine.svg_ptr(), engine.svg_len())),
    labels: read(engine.labels(), engine.labels_len() * 4),
  };
}
const fills = (svg) => [...svg.matchAll(/<path fill="([^"]+)"/g)].map((match) => match[1]).sort();

test('embedded engine traces a picture to SVG', async () => {
  const { shapes, svg } = await trace();
  assert.equal(shapes, 2);
  assert.match(svg, /^<svg [\s\S]+<\/svg>\n$/);
  assert.match(svg, /<path fill="/);
});

test('a palette limits the colors, one group each', async () => {
  const { shapes, svg } = await trace({ palette: [[0, 0, 255, 255], [250, 240, 230, 255], [200, 60, 40, 255]] });
  assert.equal(shapes, 2);
  assert.deepEqual(fills(svg), ['#c83c28', '#faf0e6']);
  assert.equal(svg.match(/<g>/g).length, 2);
});

test('palette opacity fades a color or cuts it out', async () => {
  const faded = await trace({ palette: [[255, 255, 255, 0], [220, 30, 30, 128]] });
  assert.equal(faded.shapes, 1);
  assert.deepEqual(fills(faded.svg), ['#dc1e1e']);
  assert.match(faded.svg, /fill-opacity="0.502"/);
});

test('saved labels give the same result as a full run', async () => {
  const palette = [[255, 255, 255, 255], [220, 30, 30, 255]];
  const full = await trace({ palette });
  const reused = await trace({ palette, labels: full.labels });
  assert.equal(reused.svg, full.svg);
});
