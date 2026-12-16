import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const rootDirectory = fileURLToPath(new URL('../', import.meta.url));
const outputDirectory = join(rootDirectory, 'dist');

test('build emits a home page with a link for every tool', async () => {
  const homePage = await readFile(join(outputDirectory, 'index.html'), 'utf8');
  const tools = await readdir(join(rootDirectory, 'tools'), { withFileTypes: true });
  const toolNames = tools.filter((entry) => entry.isDirectory()).map((entry) => entry.name);

  for (const toolName of toolNames) {
    assert.match(homePage, new RegExp(`href="./${toolName}/"`));
  }
});

test('each tool is emitted as a self-contained HTML page', async () => {
  const tools = await readdir(join(rootDirectory, 'tools'), { withFileTypes: true });

  for (const tool of tools.filter((entry) => entry.isDirectory())) {
    const html = await readFile(join(outputDirectory, tool.name, 'index.html'), 'utf8');

    assert.match(html, /<style>[\s\S]+<\/style>/);
    assert.match(html, /<script>[\s\S]+<\/script>/);
    assert.doesNotMatch(html, /<(?:script|img|link)\b[^>]+(?:src|href)=["']https?:\/\//i);
    assert.doesNotMatch(html, /<!-- (?:title|styles|script) -->/);
  }
});
