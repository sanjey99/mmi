import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('final release UI policy', () => {
  it('identifies the confirmed seller and explains the recurring charge before Stripe checkout', () => {
    const terms = read('app/terms.tsx');
    const plans = read('app/plans.tsx');

    expect(terms).toContain('Dharun Thambiayah');
    expect(terms).toContain('221 Exeter Road, HA2 9PF');
    expect(terms).toContain('Cancel your subscription');
    expect(terms).toContain('14 days');
    expect(terms).not.toContain('legal operating person or company has not yet been finalized');
    expect(plans).toContain('renews monthly');
    expect(plans).toContain('before the trial ends');
    expect(plans).toContain('href="/terms"');
  });

  it('offers the same three-day trial in checkout, plans, and the terms', () => {
    const checkout = read('supabase/functions/mmi-billing/index.js');
    expect(checkout).toContain('const TRIAL_DAYS = 3;');
    expect(checkout).toContain('trial_period_days: TRIAL_DAYS');
    expect(checkout).toContain('${TRIAL_DAYS}-day trial');
    expect(read('app/terms.tsx')).toContain('one three-day trial');
    expect(read('app/plans.tsx')).toContain('Start with a three-day trial');
    expect(read('app/onboarding.tsx')).toContain("publicConfig.billingEnabled === 'true' ? '/plans' : '/(tabs)'");
  });

  it('provides substantive reachable Terms and Privacy documents', () => {
    const terms = read('app/terms.tsx');
    const privacy = read('app/privacy.tsx');
    const legalFooter = read('src/components/legal/LegalFooter.tsx');

    expect(terms).toContain('Beta terms');
    expect(terms).toContain('Medical and admissions disclaimer');
    expect(terms).toContain('Acceptable use');
    expect(privacy).toContain('Information we collect');
    expect(privacy).toContain('Service providers and AI processing');
    expect(privacy).toContain('Retention and your choices');
    expect(privacy).toContain('Our application and database never store raw MMI audio');
    expect(privacy).toContain('delete the full MMI transcript immediately after successful scoring and within 24 hours when unresolved');
    expect(privacy).toContain('supporting answer excerpts of up to 300 characters per criterion');
    expect(privacy).toContain('Supporting excerpts remain with your feedback and may include a complete short answer.');
    expect(privacy).toContain('External speech and AI providers may retain or process data under their own terms');
    const progress = read('app/(tabs)/progress.tsx');
    const stationSetup = read('app/practice/mmi-station.tsx');
    expect(progress).toContain('Our application and database store no raw audio.');
    expect(progress).toContain('The full finalized transcript is deleted immediately after successful scoring; answer excerpts of up to 300 characters per criterion are retained with your feedback.');
    expect(progress).toContain('Unresolved transcript text is automatically deleted within 24 hours.');
    expect(stationSetup).toMatch(/This app and its database store no raw\s+audio\. The full finalized transcript text is deleted immediately after successful scoring;/);
    expect(stationSetup).toContain('answer excerpts of up to 300 characters per criterion are retained with your feedback;');
    expect(stationSetup).toContain('unresolved transcript text is automatically deleted within 24 hours.');
    expect(stationSetup).toContain('Your browser speech provider may process audio under its own terms.');
    expect(legalFooter).toContain("router.push('/terms')");
    expect(legalFooter).toContain("router.push('/privacy')");
    expect(read('app/(auth)/login.tsx')).toContain('<LegalFooter />');
    expect(read('app/profile.tsx')).toContain('<LegalFooter />');
  });

  it('removes visible shadow elevation from the shared UI system', () => {
    const card = read('src/components/ui/Card.tsx');
    const statCard = read('src/components/ui/StatCard.tsx');
    const spacing = read('src/theme/spacing.ts');

    expect(`${card}\n${statCard}\n${spacing}`).not.toMatch(
      /shadowColor|shadowOffset|shadowOpacity|shadowRadius|boxShadow|elevation\s*:/,
    );
  });

  it('uses corridor top rules instead of stock colored-left callout strips', () => {
    expect(read('app/(tabs)/progress.tsx')).not.toMatch(/borderLeft(Color|Width)/);
    expect(read('app/cofounder-feedback.tsx')).not.toMatch(/borderLeft(Color|Width)/);
    expect(read('src/components/ui/StatCard.tsx')).not.toMatch(/borderLeft(Color|Width)/);
  });

  it('offers public registration without privileged account metadata or an adult-only gate', () => {
    const signup = read('app/(auth)/signup.tsx');
    const authStore = read('src/stores/authStore.ts');

    expect(signup).toContain('Create your account');
    expect(signup).toContain('Return to sign in');
    expect(signup).not.toMatch(/auth\.signUp\s*\(/);
    expect(authStore).not.toMatch(/\bsignUp\s*:/);
    expect(read('src/features/auth/publicSignup.ts')).toContain('emailRedirectTo');
    for (const path of ['app/onboarding.tsx', 'app/terms.tsx', 'app/privacy.tsx', 'supabase/templates/invite.html']) {
      expect(read(path)).not.toMatch(/adults aged 18|18 or older|18 or over|I am 18/);
    }
    expect(read('supabase/templates/confirmation.html')).toContain('type=signup');
  });

  it('keeps the synthetic browser suite on a local intercepted deployment', () => {
    const playwrightConfig = read('playwright.config.ts');
    const browserSuite = read('e2e/cofounder-preview.spec.ts');

    expect(playwrightConfig).toContain('E2E_BASE_URL must target localhost');
    expect(playwrightConfig).toContain("['localhost', '127.0.0.1', '::1']");
    expect(browserSuite).toContain("'https://*.supabase.co/**'");
    expect(browserSuite).toContain('Unexpected Supabase host');
  });

  it('uses the canonical public practice URL for every feedback exit', () => {
    const feedback = read('app/practice/feedback.tsx');

    expect(feedback.match(/router\.replace\('\/practice'\)/g)).toHaveLength(3);
    expect(feedback).not.toContain("router.dismissTo('/practice')");
    expect(feedback).not.toContain('<Redirect href="/practice" />');
    expect(feedback).not.toContain("router.replace('/(tabs)/practice')");
  });

  it('renders a privacy-minimal unavailable state instead of auto-navigating', () => {
    const feedback = read('app/practice/feedback.tsx');

    expect(feedback).toContain('Feedback unavailable');
    expect(feedback).toContain('This review cannot be opened from the current account or browser session.');
    expect(feedback).not.toMatch(/belongs to another|different user|session exists/i);
  });

  it('waits for restored authentication before deciding feedback ownership', () => {
    const feedback = read('app/practice/feedback.tsx');

    expect(feedback).toContain('const authLoading = useAuthStore(state => state.loading)');
    expect(feedback).toContain(
      'if (authLoading || !hasOwnedCachedSession || !scoreResult || !currentQuestion) return;',
    );
    expect(feedback).toContain('if (authLoading) return null;');
  });

  it('declares the configured Expo Babel preset as a direct build dependency', () => {
    const babelConfig = read('babel.config.js');
    const packageJson = JSON.parse(read('package.json')) as {
      devDependencies?: Record<string, string>;
    };

    expect(babelConfig).toContain("'babel-preset-expo'");
    expect(packageJson.devDependencies?.['babel-preset-expo']).toBe('~55.0.24');
  });
});
