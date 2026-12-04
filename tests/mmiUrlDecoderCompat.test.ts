import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const decodeUriComponent = require('decode-uri-component');
const queryString = require('query-string');

test('local decoder is CommonJS-compatible and preserves malformed percent encodings', () => {
  assert.equal(typeof decodeUriComponent, 'function');
  assert.equal(decodeUriComponent('%E0%A4%A'), '%E0%A4%A');
  assert.equal(decodeUriComponent('%C2'), '\uFFFD');
  assert.equal(decodeUriComponent('%E2%9C%93'), '✓');
});

test('query-string resolves the patched local decoder without a nested package link', () => {
  assert.deepEqual(queryString.parse('?answer=%E0%A4%A'), Object.assign(Object.create(null), { answer: '%E0%A4%A' }));
  assert.equal(existsSync(join(dirname(require.resolve('query-string')), 'node_modules/decode-uri-component')), false);
});
