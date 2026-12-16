import { execFileSync } from 'node:child_process';
import { access, readdir, readFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
  const toolPath = join(toolsDirectory, toolDirectory.name);
  const packagePath = join(toolPath, 'package.json');
  const packageJson = JSON.parse(await readFile(packagePath, 'utf8'));

  if (packageJson.name !== toolDirectory.name || typeof packageJson.scripts?.build !== 'string') {
    throw new Error(`${packagePath} must define this tool's name and a build script`);
  }

  execFileSync('npm', ['run', 'build', '--prefix', toolPath], {
    cwd: rootDirectory,
    stdio: 'inherit',
  });
  await access(join(outputDirectory, toolDirectory.name, 'index.html'));
  console.log(`Built ${toolDirectory.name}`);
}

await mkdir(outputDirectory, { recursive: true });
const homePage = await readFile(join(rootDirectory, 'site', 'index.html'), 'utf8');
await writeFile(join(outputDirectory, 'index.html'), homePage);
