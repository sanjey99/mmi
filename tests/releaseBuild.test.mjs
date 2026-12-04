import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compilePublicConfig, verifyBundle } from '../scripts/web-release-config.mjs';

test('direct-upload assets serve account links and station routes on a fresh navigation', async () => {
  const { writeRouteShells } = await import('../scripts/web-route-shells.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'mmi-route-shells-'));
  try {
    await writeRouteShells('app', dir, '<html>verified entry</html>');
    for (const path of ['signup', 'auth/callback', 'set-password', 'practice/mmi-station', 'admin', 'plans']) {
      assert.equal(await readFile(join(dir, path + '.html'), 'utf8'), '<html>verified entry</html>');
    }
    for (const path of ['_layout', '(auth)/login', '_expo', 'index']) {
      await assert.rejects(readFile(join(dir, path + '.html')), { code: 'ENOENT' });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const testEnv = {
  EXPO_PUBLIC_SUPABASE_URL: 'https://e2e.supabase.co',
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'synthetic-publishable-key',
};
const release = {
  EXPO_PUBLIC_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_' + 'a'.repeat(30),
};

test('release rejects a test backend, non-public credentials and test CAPTCHA keys', () => {
  for (const settings of [
    testEnv, { ...release, EXPO_PUBLIC_SUPABASE_URL: testEnv.EXPO_PUBLIC_SUPABASE_URL },
    { ...release, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_secret_private' },
    { ...release, EXPO_PUBLIC_SUPABASE_URL: 'http://localhost' },
    { ...release, EXPO_PUBLIC_SUPABASE_URL: 'https://your-project-ref.supabase.co' },
    { ...release, EXPO_PUBLIC_SUPABASE_URL: 'https://someone@project.supabase.co' },
    { ...release, EXPO_PUBLIC_AUTH_CAPTCHA_ENABLED: 'yes' },
    { ...release, EXPO_PUBLIC_AUTH_CAPTCHA_ENABLED: 'true', EXPO_PUBLIC_TURNSTILE_SITE_KEY: '1x00000000000000000000AA' },
  ]) assert.throws(() => compilePublicConfig(settings, false));
});

test('registration defaults closed and an open release needs a configured CAPTCHA', () => {
  assert.equal(compilePublicConfig(release, false).registrationEnabled, 'false');
  assert.throws(() => compilePublicConfig({ ...release, EXPO_PUBLIC_REGISTRATION_ENABLED: 'true' }, false));
  assert.equal(compilePublicConfig({ ...release, EXPO_PUBLIC_REGISTRATION_ENABLED: 'true',
    EXPO_PUBLIC_AUTH_CAPTCHA_ENABLED: 'true', EXPO_PUBLIC_TURNSTILE_SITE_KEY: '0x4AAAAAAAvalidSiteKey' }, false).registrationEnabled, 'true');
  assert.throws(() => compilePublicConfig({ ...release, EXPO_PUBLIC_AI_MODEL_PROFILE: 'unknown' }, false));
});

test('billing defaults off and is verified alongside the registration settings', () => {
  const off = compilePublicConfig(release, false);
  assert.equal(off.billingEnabled, 'false');
  const on = compilePublicConfig({ ...release, EXPO_PUBLIC_BILLING_ENABLED: 'true' }, false);
  assert.equal(on.billingEnabled, 'true');
  assert.throws(() => verifyBundle(encodeURIComponent(JSON.stringify(off)), on));
  assert.throws(() => compilePublicConfig({ ...release, EXPO_PUBLIC_BILLING_ENABLED: 'yes' }, false));
});

test('test builds require synthetic auth and the artifact must contain the exact config it consumes', () => {
  assert.throws(() => compilePublicConfig(release, true));
  const config = compilePublicConfig(testEnv, true);
  const source = 'decodeURIComponent("' + encodeURIComponent(JSON.stringify(config)) + '")';
  verifyBundle(source, config);
  assert.throws(() => verifyBundle(source, { ...config, captchaEnabled: 'true' }));
});

test('both deployment targets deny third-party framing and disable callback caching', () => {
  for (const path of ['public/_headers', 'vercel.json']) {
    const source = readFileSync(path, 'utf8');
    for (const value of ["frame-ancestors 'none'", 'X-Frame-Options', 'DENY', '/auth/callback', 'no-store']) assert.ok(source.includes(value));
  }
});
