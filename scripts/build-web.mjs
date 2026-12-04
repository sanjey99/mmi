import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePublicConfig, verifyBundle } from './web-release-config.mjs';
import { writeRouteShells } from './web-route-shells.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const expoRequire = createRequire(require.resolve('expo/package.json'));
const synthetic = process.argv[2] === '--test';
const target = join(root, synthetic ? 'dist-test' : 'dist');
expoRequire('@expo/env').loadProjectEnv(root, { mode: 'production', silent: true });
const config = compilePublicConfig(process.env, synthetic);
const staging = await mkdtemp(join(root, '.web-export-'));
const output = join(staging, 'next');
const previous = join(staging, 'previous');
let saved = false;
try {
  const cli = join(dirname(require.resolve('expo/package.json')), 'bin/cli');
  const run = spawnSync(process.execPath, [cli, 'export', '--platform', 'web', '--clear', '--output-dir', output], {
    cwd: root, stdio: 'inherit', env: { ...process.env, NODE_ENV: 'production', EXPO_PUBLIC_MMI_WEB_CONFIG: encodeURIComponent(JSON.stringify(config)) },
  });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error('Expo export failed.');
  const html = await readFile(join(output, 'index.html'), 'utf8');
  const entry = html.match(/<script\b[^>]*\bsrc="\/(?:(_expo\/static\/js\/web\/[\w.-]+\.js))"/);
  if (!entry) throw new Error('Could not verify the exported web entry point.');
  verifyBundle(await readFile(join(output, entry[1]), 'utf8'), config);
  await writeRouteShells(join(root, 'app'), output, html);
  try { await rename(target, previous); saved = true; }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
  await rename(output, target);
  saved = false;
} finally {
  if (saved) await rename(previous, target);
  await rm(staging, { recursive: true, force: true });
}
console.log(synthetic ? 'Verified test export in dist-test/.' : 'Verified release export in dist/.');
