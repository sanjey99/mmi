import { isIP } from 'node:net';

function flag(value, name) {
  if (value == null || value === '' || value === 'false') return 'false';
  if (value === 'true') return value;
  throw new Error(name + ' must be true or false.');
}

function isPublicKey(key, host) {
  if (/^sb_publishable_[\w-]{16,}$/.test(key)) return true;
  const parts = key.split('.');
  if (parts.length !== 3 || !parts.every(part => /^[\w-]+$/.test(part))) return false;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    return claims.role === 'anon' && (!host.endsWith('.supabase.co') || claims.ref === host.split('.')[0]);
  } catch { return false; }
}

export function compilePublicConfig(env, synthetic) {
  const url = new URL(env.EXPO_PUBLIC_SUPABASE_URL);
  const key = env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';
  const host = url.hostname;
  if (url.protocol !== 'https:' || url.href !== url.origin + '/' || url.username || url.password ||
      !host.includes('.') || isIP(host) || host.startsWith('[') || url.port) {
    throw new Error('A public HTTPS Supabase project origin is required.');
  }
  const dummyKey = '1x00000000000000000000AA';
  const captchaEnabled = flag(env.EXPO_PUBLIC_AUTH_CAPTCHA_ENABLED, 'CAPTCHA');
  const billingEnabled = flag(env.EXPO_PUBLIC_BILLING_ENABLED, 'Billing');
  const registrationEnabled = flag(env.EXPO_PUBLIC_REGISTRATION_ENABLED, 'Registration');
  const siteKey = env.EXPO_PUBLIC_TURNSTILE_SITE_KEY ?? '';
  const profile = env.EXPO_PUBLIC_AI_MODEL_PROFILE || 'default';
  if (!['default', 'gpt-5.5'].includes(profile)) throw new Error('Unsupported deployment profile.');
  if (synthetic) {
    if (url.origin !== 'https://e2e.supabase.co' || key !== 'synthetic-publishable-key' ||
        profile !== 'default' || (siteKey && siteKey !== dummyKey)) throw new Error('Test exports require the CI fixture settings.');
  } else {
    if (/(^|\.)(localhost|example|test|invalid)(\.|$)|^(e2e|your-project-ref)\./i.test(host) || !isPublicKey(key, host)) {
      throw new Error('Release export requires a connected backend and its public client key.');
    }
    if (/^[1-3]x0+[A-Z]{2}$/.test(siteKey)) throw new Error('Test CAPTCHA keys cannot be released.');
    if (registrationEnabled === 'true' && (captchaEnabled !== 'true' || profile !== 'default')) {
      throw new Error('Public registration requires a candidate deployment with CAPTCHA enabled.');
    }
  }
  if (captchaEnabled === 'true' && !/^[\w-]{10,128}$/.test(siteKey)) throw new Error('A valid public CAPTCHA site key is required.');
  return { supabaseUrl: url.origin, supabaseKey: key, profile, registrationEnabled, billingEnabled, captchaEnabled, siteKey };
}

export function verifyBundle(source, config) {
  if (!source.includes(encodeURIComponent(JSON.stringify(config)))) throw new Error('Exported JavaScript has stale or missing public settings.');
}
