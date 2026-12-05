import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import glob from '../packages/glob-legacy-compat/index.cjs';

async function withFixture(run) {
  const directory = await mkdtemp(join(tmpdir(), 'interview-station-glob-'));
  try {
    await mkdir(join(directory, 'nested'));
    await mkdir(join(directory, 'ignored'));
    await Promise.all([
      writeFile(join(directory, 'a.js'), ''),
      writeFile(join(directory, 'b.ts'), ''),
      writeFile(join(directory, '.hidden.js'), ''),
      writeFile(join(directory, 'nested', 'c.js'), ''),
      writeFile(join(directory, 'ignored', 'skip.js'), ''),
    ]);
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('glob 7 compatibility adapter preserves callback and promisify results', async () => {
  await withFixture(async directory => {
    const callbackMatches = await new Promise((resolve, reject) => {
      glob('**/*.js', { cwd: directory, nodir: true, ignore: ['ignored/**'] }, (error, matches) => error ? reject(error) : resolve(matches));
    });
    assert.deepEqual(callbackMatches, ['a.js', 'nested/c.js']);
    assert.deepEqual(await promisify(glob)('**/*.js', { cwd: directory, nodir: true, ignore: ['ignored/**'] }), ['a.js', 'nested/c.js']);
  });
});

test('glob 7 compatibility adapter preserves sync dotfile and ignore behavior', async () => {
  await withFixture(directory => {
    assert.deepEqual(
      glob.sync(['**/*.js', '**/*.ts'], { cwd: directory, dot: true, nodir: true, ignore: ['ignored/**'] }),
      ['.hidden.js', 'a.js', 'b.ts', 'nested/c.js'],
    );
  });
});

test('glob 7 compatibility adapter treats braces as magic', () => {
  assert.equal(glob.hasMagic('plain.js'), false);
  assert.equal(glob.hasMagic('{one,two}.js'), true);
  assert.equal(glob.hasMagic('src/*.{js,ts}'), true);
});
