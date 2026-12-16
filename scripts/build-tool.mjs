import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDirectory = fileURLToPath(new URL('../', import.meta.url));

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

export async function buildTool(toolDirectoryUrl, title) {
  const toolDirectory = fileURLToPath(toolDirectoryUrl);
  const slug = basename(toolDirectory);

  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw new Error(`Tool directory name "${slug}" must be a lowercase URL slug`);
  }

  const sourceDirectory = join(toolDirectory, 'src');
  const [html, css, javascript] = await Promise.all([
    readFile(join(sourceDirectory, 'index.html'), 'utf8'),
    readFile(join(sourceDirectory, 'styles.css'), 'utf8'),
    readFile(join(sourceDirectory, 'main.js'), 'utf8'),
  ]);

  let output = replaceOnce(html, '<!-- title -->', escapeHtml(title), join(sourceDirectory, 'index.html'));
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
}
