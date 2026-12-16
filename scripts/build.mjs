import { readdir, readFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootDirectory = fileURLToPath(new URL('../', import.meta.url));
const toolsDirectory = join(rootDirectory, 'tools');
const outputDirectory = join(rootDirectory, 'dist');

await rm(outputDirectory, { recursive: true, force: true });

const tools = await readdir(toolsDirectory, { withFileTypes: true });
const toolDirectories = tools.filter((entry) => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));

if (toolDirectories.length === 0) {
  throw new Error('No tools found in tools/');
}

for (const toolDirectory of toolDirectories) {
  const buildPath = join(toolsDirectory, toolDirectory.name, 'build.mjs');
  const toolBuild = await import(pathToFileURL(buildPath));

  if (typeof toolBuild.build !== 'function') {
    throw new Error(`${buildPath} must export a build() function`);
  }

  await toolBuild.build();
  console.log(`Built ${toolDirectory.name}`);
}

await mkdir(outputDirectory, { recursive: true });
const homePage = await readFile(join(rootDirectory, 'site', 'index.html'), 'utf8');
await writeFile(join(outputDirectory, 'index.html'), homePage);
