import { expect, test } from '@playwright/test';

test('invitation-only builds close direct registration and keep sign-in available', async ({ page }) => {
  test.skip(process.env.EXPO_PUBLIC_REGISTRATION_ENABLED === 'true', 'Requires the invitation-only export.');
  const accountRequests: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === 'http://127.0.0.1:4173') return route.continue();
    accountRequests.push(url.pathname);
    return route.abort();
  });
  await page.goto('/signup');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText('Registration is by invitation.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Create an account' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Enter circuit' })).toBeEnabled();
  expect(accountRequests).toEqual([]);
});
