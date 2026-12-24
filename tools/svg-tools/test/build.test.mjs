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

test('embedded engine traces a picture to SVG', async () => {
  // "AGFzbQ" is the WebAssembly magic number in base64.
  const wasm = Buffer.from(html.match(/"(AGFzbQ[A-Za-z0-9+/=]+)"/)[1], 'base64');
  const module = await WebAssembly.compile(wasm);
  const imports = {};
  for (const { module: name, name: field } of WebAssembly.Module.imports(module)) {
    (imports[name] ??= {})[field] = () => 0;
  }
  const engine = (await WebAssembly.instantiate(module, imports)).exports;
  engine._initialize();

  // A red square on white.
  const size = 48;
  const pixels = new Uint8Array(size * size * 4).fill(255);
  for (let y = 12; y < 36; y++) {
    for (let x = 12; x < 36; x++) pixels.set([220, 30, 30], (y * size + x) * 4);
  }
  const input = engine.input_ptr(pixels.length) >>> 0;
  new Uint8Array(engine.memory.buffer).set(pixels, input);

  assert.equal(engine.run(size, size, 1, 1e6), 2);
  const bytes = new Uint8Array(engine.memory.buffer, engine.svg_ptr() >>> 0, engine.svg_len());
  const svg = new TextDecoder().decode(bytes);
  assert.match(svg, /^<svg [\s\S]+<\/svg>\n$/);
  assert.match(svg, /<path fill="/);
});
