import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runClang } from '@yowasp/clang';
import { build as bundle } from 'esbuild';

const projectDirectory = fileURLToPath(new URL('.', import.meta.url));
const rootDirectory = fileURLToPath(new URL('../../', import.meta.url));
const slug = basename(projectDirectory);
const sourceDirectory = join(projectDirectory, 'src');

// Clang itself runs as WebAssembly from npm, so no system compiler is needed.
const clangArguments = [
  'clang++',
  '-std=c++20',
  '-O3',
  '-msimd128',
  '-ffast-math',
  '-fno-exceptions',
  '-fno-rtti',
  '-mexec-model=reactor',
  '-Wl,--strip-all',
];

// Lets JavaScript import a .cpp file as the bytes of its compiled WebAssembly.
const cppPlugin = {
  name: 'cpp',
  setup(build) {
    build.onLoad({ filter: /\.cpp$/ }, async ({ path }) => {
      const source = basename(path);
      const output = await runClang([...clangArguments, source, '-o', 'output.wasm'], {
        [source]: await readFile(path),
      });
      return { contents: output['output.wasm'], loader: 'binary', watchFiles: [path] };
    });
  },
};

function replaceOnce(source, marker, replacement, filePath) {
  const parts = source.split(marker);

  if (parts.length !== 2) {
    throw new Error(`${filePath} must contain exactly one ${marker} marker`);
  }

  return parts.join(replacement);
}

const htmlPath = join(sourceDirectory, 'index.html');
const [html, cssBundle, javascriptBundle] = await Promise.all([
  readFile(htmlPath, 'utf8'),
  bundle({
    entryPoints: [join(sourceDirectory, 'styles.css')],
    bundle: true,
    write: false,
    loader: { '.woff2': 'dataurl' },
    legalComments: 'inline',
  }),
  bundle({
    entryPoints: [join(sourceDirectory, 'main.js')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    legalComments: 'none',
    plugins: [cppPlugin],
  }),
]);
const css = cssBundle.outputFiles[0].text;
const javascript = javascriptBundle.outputFiles[0].text;

let output = replaceOnce(
  html,
  '<!-- styles -->',
  `<style>\n${css.replaceAll('</style', '<\\/style')}\n</style>`,
  htmlPath,
);
output = replaceOnce(
  output,
  '<!-- script -->',
  `<script>\n${javascript.replaceAll('</script', '<\\/script')}\n</script>`,
  htmlPath,
);

const outputDirectory = join(rootDirectory, 'dist', slug);
await mkdir(outputDirectory, { recursive: true });
await writeFile(join(outputDirectory, 'index.html'), output);
