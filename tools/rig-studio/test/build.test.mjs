import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const outputPath = fileURLToPath(new URL('../../../dist/rig-studio/index.html', import.meta.url));

test('build emits Rig Studio as a self-contained full-window page', async () => {
  const html = await readFile(outputPath, 'utf8');

  assert.match(html, /<title>Rig Studio<\/title>/);
  assert.match(html, /class="app"/);
  assert.match(html, /height:\s*100dvh/);
  assert.match(html, /<style>[\s\S]+<\/style>/);
  assert.match(html, /<script>[\s\S]+<\/script>/);
  assert.match(html, /Bring a drawing to life/);
  assert.doesNotMatch(html, /<(?:script|img|link)\b[^>]+(?:src|href)=["']https?:\/\//i);
  assert.doesNotMatch(html, /<!-- (?:title|styles|script) -->/);
});
