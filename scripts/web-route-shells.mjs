import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';

// Cloudflare's dashboard uploader doesn't apply Wrangler's SPA fallback.
// An HTML asset for each concrete Expo route also handles email deep links.
export async function writeRouteShells(app, output, html) {
  const files = await readdir(app, { recursive: true });
  const paths = new Set();
  for (const file of files) {
    if (!file.endsWith('.tsx')) continue;
    const parts = file.slice(0, -4).split(sep).filter(part => !part.startsWith('('));
    if (parts.some(part => part.startsWith('_') || part.startsWith('+') || part.includes('['))) continue;
    if (parts.at(-1) === 'index') parts.pop();
    if (parts.length) paths.add(join(output, ...parts) + '.html');
  }
  for (const path of paths) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, html, { flag: 'wx' });
  }
}
