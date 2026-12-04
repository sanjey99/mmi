export type BillingPlan = 'starter' | 'plus' | 'unlimited';

type Invoke = (name: string, options: { body: Record<string, unknown> }) => PromiseLike<{
  data: unknown;
  error: unknown;
}>;

type BillingStatus = {
  plan: BillingPlan | null;
  status: string | null;
  accessUntil: string | null;
  checkoutState: string | null;
  canManage: boolean;
};

type CheckoutResult =
  | { url: string }
  | { result: 'waitlist' | 'manage_subscription' | 'trial_used' | 'try_later' | 'checkout_in_progress' | 'refresh_status' };

function isPlan(value: unknown): value is BillingPlan {
  return value === 'starter' || value === 'plus' || value === 'unlimited';
}

function stripeUrl(value: unknown, host: 'checkout.stripe.com' | 'billing.stripe.com'): string {
  if (typeof value !== 'string') throw new Error('Billing unavailable');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Billing unavailable');
  }
  if (url.origin !== `https://${host}` || url.username || url.password) {
    throw new Error('Billing unavailable');
  }
  return url.href;
}

export function createBillingClient(invoke: Invoke) {
  async function request(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { data, error } = await invoke('mmi-billing', { body });
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Billing unavailable');
    return data as Record<string, unknown>;
  }

  return {
    async status(): Promise<BillingStatus> {
      const { plan, status, accessUntil, checkoutState, canManage } = await request({ action: 'status', recover: true });
      return {
        plan: isPlan(plan) ? plan : null,
        status: typeof status === 'string' ? status : null,
        accessUntil: typeof accessUntil === 'string' ? accessUntil : null,
        checkoutState: typeof checkoutState === 'string' ? checkoutState : null,
        canManage: canManage === true,
      };
    },
    async checkout(plan: BillingPlan, trial: boolean): Promise<CheckoutResult> {
      const { url, result } = await request({ action: 'checkout', plan, trial });
      switch (result) {
        case 'waitlist':
        case 'manage_subscription':
        case 'trial_used':
        case 'try_later':
        case 'checkout_in_progress':
        case 'refresh_status':
          return { result };
        default:
          return { url: stripeUrl(url, 'checkout.stripe.com') };
      }
    },
    async cancelCheckout(): Promise<void> {
      const { result } = await request({ action: 'cancel_checkout' });
      if (result !== 'checkout_canceled' && result !== 'refresh_status') throw new Error('Billing unavailable');
    },
    async portal(): Promise<string> {
      const { url } = await request({ action: 'portal' });
      return stripeUrl(url, 'billing.stripe.com');
    },
  };
}
