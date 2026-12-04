import { expect, test } from '@playwright/test';

const billingEnabled = process.env.EXPO_PUBLIC_BILLING_ENABLED === 'true';
const user = {
  id: '27000000-0000-4000-8000-000000000001', email: 'waitlist-fixture@example.test',
  aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-11-27T12:00:00Z',
};

test('pricing stays visible while payments are disabled', async ({ page }) => {
  test.skip(billingEnabled, 'Requires the payments-disabled build.');
  await page.goto('/plans');
  await expect(page.getByRole('heading', { name: 'Practice plans', exact: true })).toBeVisible();
  await expect(page.getByText('Online subscriptions are currently unavailable')).toBeVisible();
  await expect(page.getByText('£7.99 / month')).toBeVisible();
  await expect(page.getByText('£12.99 / month')).toBeVisible();
  await expect(page.getByText('£17.99 / month')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose Starter' })).toHaveCount(0);
});

test('capacity opens the verified-email waitlist with marketing off by default', async ({ page }) => {
  test.skip(!billingEnabled, 'Requires the payments-enabled build with synthetic credentials.');
  const submitted: unknown[] = [];
  await page.addInitScript(({ storedUser, expiry }) => {
    sessionStorage.setItem('sb-e2e-auth-token', JSON.stringify({
      access_token: 'synthetic-access-token', refresh_token: 'synthetic-refresh-token',
      expires_at: expiry, token_type: 'bearer', user: storedUser,
    }));
  }, { storedUser: user, expiry: Math.floor(Date.now() / 1_000) + 3_600 });
  await page.route(/^https?:\/\/(?!localhost[:/]|127\.0\.0\.1[:/])/, route => route.abort('blockedbyclient'));
  await page.route('https://e2e.supabase.co/**', route => {
    const path = new URL(route.request().url()).pathname;
    const json = (data: unknown) => route.fulfill({ json: data });
    if (path === '/auth/v1/user') return json(user);
    if (path === '/rest/v1/profiles') return json({ id: user.id, onboarding_complete: true, is_admin: false });
    if (path === '/functions/v1/mmi-billing') {
      const body = route.request().postDataJSON();
      if (body.action === 'status') return json({ canManage: false, status: null });
      expect(body).toEqual({ action: 'checkout', plan: 'starter', trial: true });
      return json({ result: 'waitlist' });
    }
    if (path === '/rest/v1/rpc/join_mmi_billing_waitlist') {
      submitted.push(route.request().postDataJSON());
      return json(null);
    }
    return json(null);
  });

  await page.goto('/plans');
  await page.getByRole('button', { name: 'Choose Starter' }).click();
  await expect(page.getByRole('heading', { name: 'Paid places are full' })).toBeVisible();
  await expect(page.getByText(/waitlist-fixture@example\.test/)).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Also email me Interview Station news' })).not.toBeChecked();
  await page.getByRole('button', { name: 'Join the waitlist' }).click();
  await expect(page.getByText('You’re on the waitlist')).toBeVisible();
  expect(submitted).toEqual([{ p_marketing_opt_in: false }]);
});
