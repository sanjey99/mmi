import { describe, expect, it, vi } from 'vitest';
import { createWaitlistDispatchHandler } from '../supabase/functions/mmi-waitlist-dispatch/handler';

const token = 'a'.repeat(64);
const offerId = '75145c88-c433-4831-b263-b0f30557dc2a';
const email = 'waiting-candidate@example.test';
const now = Date.parse('2026-12-04T12:00:00Z');

function setup({ expired = false, accepted = true } = {}) {
  const fetcher = vi.fn(async (_url: string, _options: RequestInit) => new Response(
    accepted ? '{"id":"resend-fixture"}' : '{}', { status: accepted ? 200 : 429 },
  ));
  const claim = vi.fn(async () => ({ data: [{ offer_id: offerId, email, expires_at: new Date(now + (expired ? -1 : 60_000)).toISOString() }], error: null }));
  const markSent = vi.fn(async (_id: string) => ({ error: null }));
  const handler = createWaitlistDispatchHandler({
    token, resendKey: 're_test_fixture', from: 'Interview Station <updates@auth.theinterviewstation.com>',
    plansUrl: 'https://www.theinterviewstation.com/plans', claim, markSent, request: fetcher, now: () => now,
  });
  return { handler, claim, markSent, fetcher };
}

function dispatch(authorization = `Bearer ${token}`) {
  return new Request('https://backend.example.test/functions/v1/mmi-waitlist-dispatch', { method: 'POST', headers: { Authorization: authorization } });
}

describe('waitlist email dispatch', () => {
  it('rejects unauthorized requests before claiming a seat or calling Resend', async () => {
    const { handler, claim, fetcher } = setup();
    expect((await handler(dispatch('Bearer invalid'))).status).toBe(401);
    expect(claim).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('uses a stable Resend idempotency key and acknowledges an accepted offer', async () => {
    const { handler, markSent, fetcher } = setup();
    const response = await handler(dispatch());
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain(email);
    const [url, options] = fetcher.mock.calls[0];
    expect(url).toBe('https://api.resend.com/emails');
    expect(new Headers(options.headers).get('Idempotency-Key')).toBe(`mmi-waitlist/${offerId}`);
    expect(JSON.parse(String(options.body))).toMatchObject({ to: [email], text: expect.stringContaining('/plans') });
    expect(markSent).toHaveBeenCalledWith(offerId, expect.any(AbortSignal));
  });

  it.each([{ expired: true }, { accepted: false }])('leaves failed or expired notifications unacknowledged (%o)', async options => {
    const { handler, markSent, fetcher } = setup(options);
    const response = await handler(dispatch());
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain(email);
    expect(markSent).not.toHaveBeenCalled();
    if (options.expired) expect(fetcher).not.toHaveBeenCalled();
  });
});
