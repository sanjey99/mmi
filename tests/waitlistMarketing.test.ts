import { describe, expect, it, vi } from 'vitest';
import { createWaitlistMarketingDispatch } from '../supabase/functions/mmi-waitlist-dispatch/marketing';

const address = 'fixture+waitlist@example.test';
const contactId = '92f487d9-a25e-482c-85e1-d4d95249f0af';
const segmentId = '04558776-cad4-44ef-8e3c-74f8f7dd5ed3';
const leaseId = '2e87609f-53ad-46c2-823d-ee0f4cda87bc';
const signal = new AbortController().signal;

function fixture(subscribed: boolean, responses: Response[]) {
  const request = vi.fn(async (_url: string, _options: RequestInit) => {
    const next = responses.shift();
    if (!next) throw new Error('Unexpected provider call');
    return next;
  });
  const finish = vi.fn(async (_id: string, _success: boolean, _signal: AbortSignal) => ({ error: null }));
  const reportFailure = vi.fn();
  const run = createWaitlistMarketingDispatch({
    apiKey: `fixture-for-${segmentId}`, segmentId, request, finish, reportFailure,
    claim: async () => ({ data: [{ lease_id: leaseId, email: address, subscribed }], error: null }),
  });
  return { request, finish, run, reportFailure };
}

describe('marketing contact sync', () => {
  it('honors an existing Resend unsubscribe', async () => {
    const { request, finish, run } = fixture(true, [Response.json({ id: contactId, unsubscribed: true })]);
    await expect(run(signal)).resolves.toBe('synced');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(`https://api.resend.com/contacts/${address}`, expect.anything());
    expect(finish).toHaveBeenCalledWith(leaseId, true, signal);
  });

  it('adds an opted-in contact only to the configured segment', async () => {
    const { request, run } = fixture(true, [Response.json({ id: contactId, unsubscribed: false }), Response.json({ id: contactId })]);
    await expect(run(signal)).resolves.toBe('synced');
    expect(request).toHaveBeenLastCalledWith(`https://api.resend.com/contacts/${contactId}/segments/${segmentId}`, expect.objectContaining({ method: 'POST' }));
  });

  it('checks unsubscribe again after creating a contact', async () => {
    const { request, run } = fixture(true, [
      new Response(null, { status: 404 }), new Response(null, { status: 409 }),
      Response.json({ id: contactId, unsubscribed: true }),
    ]);
    await expect(run(signal)).resolves.toBe('synced');
    expect(request).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(request.mock.calls[1][1].body))).toEqual({ email: address });
  });

  it('withdraws consent without deleting or globally unsubscribing a contact', async () => {
    const { request, run } = fixture(false, [Response.json({ id: contactId, unsubscribed: false }), new Response(null, { status: 204 })]);
    await expect(run(signal)).resolves.toBe('synced');
    expect(request).toHaveBeenLastCalledWith(`https://api.resend.com/contacts/${contactId}/segments/${segmentId}`, expect.objectContaining({ method: 'DELETE' }));
  });

  it('marks provider errors for retry', async () => {
    const { finish, run, reportFailure } = fixture(true, [new Response('private provider response', { status: 429 })]);
    await expect(run(signal)).resolves.toBe('retry');
    expect(finish).toHaveBeenCalledWith(leaseId, false, signal);
    expect(reportFailure.mock.calls).toEqual([['lookup', 429]]);
  });

  it('reports the known invalid key response as a safe identifier', async () => {
    const { run, reportFailure } = fixture(true, [Response.json({
      name: 'validation_error', message: 'API key is invalid', unrelated: address,
    }, { status: 400 })]);
    await expect(run(signal)).resolves.toBe('retry');
    expect(reportFailure.mock.calls).toEqual([['invalid_api_key', 400]]);
  });
});
