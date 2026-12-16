import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as bundle } from 'esbuild';

const projectDirectory = fileURLToPath(new URL('.', import.meta.url));
const rootDirectory = fileURLToPath(new URL('../../', import.meta.url));
const slug = basename(projectDirectory);

function replaceOnce(source, marker, replacement, filePath) {
  const firstIndex = source.indexOf(marker);

  if (firstIndex === -1 || source.indexOf(marker, firstIndex + marker.length) !== -1) {
    throw new Error(`${filePath} must contain exactly one ${marker} marker`);
  }

  return source.replace(marker, replacement);
}

function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const sourceDirectory = join(projectDirectory, 'src');
const [html, css, javascriptBundle] = await Promise.all([
  readFile(join(sourceDirectory, 'index.html'), 'utf8'),
  readFile(join(sourceDirectory, 'styles.css'), 'utf8'),
  bundle({
    entryPoints: [join(sourceDirectory, 'main.js')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    legalComments: 'none',
  }),
]);
const javascript = javascriptBundle.outputFiles[0].text;

let output = replaceOnce(html, '<!-- title -->', escapeHtml('Rig Studio'), join(sourceDirectory, 'index.html'));
output = replaceOnce(
  output,
  '<!-- styles -->',
  `<style>\n${css.replaceAll('</style', '<\\/style')}\n</style>`,
  join(sourceDirectory, 'index.html'),
);
output = replaceOnce(
  output,
  '<!-- script -->',
  `<script>\n${javascript.replaceAll('</script', '<\\/script')}\n</script>`,
  join(sourceDirectory, 'index.html'),
);

const outputDirectory = join(rootDirectory, 'dist', slug);
await mkdir(outputDirectory, { recursive: true });
await writeFile(join(outputDirectory, 'index.html'), output);
