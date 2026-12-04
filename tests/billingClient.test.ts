import { describe, expect, it, vi } from 'vitest';
import { createBillingClient } from '../src/features/billing/client';

describe('billing client', () => {
  it('passes the existing plan and trial flag through to Stripe checkout', async () => {
    const invoke = vi.fn(async () => ({ data: { url: 'https://checkout.stripe.com/c/pay/cs_test_fixture' }, error: null }));
    const client = createBillingClient(invoke);
    await expect(client.checkout('starter', true)).resolves.toEqual({ url: 'https://checkout.stripe.com/c/pay/cs_test_fixture' });
    expect(invoke).toHaveBeenCalledWith('mmi-billing', { body: { action: 'checkout', plan: 'starter', trial: true } });
  });

  it.each(['https://checkout.stripe.com.example.test/', 'https://checkout.stripe.com@example.test/', 'http://checkout.stripe.com/'])('rejects an unexpected payment URL %s', async url => {
    const client = createBillingClient(async () => ({ data: { url }, error: null }));
    await expect(client.checkout('plus', false)).rejects.toThrow('Billing unavailable');
  });

  it('preserves the capacity outcome for the waitlist screen', async () => {
    const client = createBillingClient(async () => ({ data: { result: 'waitlist' }, error: null }));
    await expect(client.checkout('unlimited', false)).resolves.toEqual({ result: 'waitlist' });
  });

  it('recovers checkout state and supports the Stripe billing portal', async () => {
    const invoke = vi.fn()
      .mockResolvedValueOnce({ error: null, data: { plan: 'starter', status: 'trialing', accessUntil: '2027-01-02T00:00:00Z', checkoutState: 'complete', canManage: true } })
      .mockResolvedValueOnce({ error: null, data: { url: 'https://billing.stripe.com/p/session/fixture' } });
    const client = createBillingClient(invoke);
    await expect(client.status()).resolves.toMatchObject({ plan: 'starter', status: 'trialing', canManage: true });
    expect(invoke).toHaveBeenCalledWith('mmi-billing', { body: { action: 'status', recover: true } });
    await expect(client.portal()).resolves.toBe('https://billing.stripe.com/p/session/fixture');
  });
});
