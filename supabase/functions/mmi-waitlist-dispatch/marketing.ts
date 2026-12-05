const contactsEndpoint = 'https://api.resend.com/contacts';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

type Outcome = 'unconfigured' | 'no_contact' | 'synced' | 'retry';
type FailureStage = 'lookup' | 'create' | 'contact_response' | 'segment' | 'request' | 'invalid_api_key';
type SyncJob = Readonly<{ lease_id: string; email: string; subscribed: boolean }>;

function parseJob(value: unknown): SyncJob | null {
  if (!Array.isArray(value) || value.length > 1) throw new Error('Invalid contact sync response');
  if (value.length === 0) return null;
  const row = (value[0] ?? {}) as Partial<SyncJob>;
  if (typeof row.lease_id !== 'string' || !uuid.test(row.lease_id)
    || typeof row.email !== 'string' || row.email.length > 320 || !/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/u.test(row.email)
    || typeof row.subscribed !== 'boolean') throw new Error('Invalid contact sync job');
  return { lease_id: row.lease_id, email: row.email, subscribed: row.subscribed };
}

export function createWaitlistMarketingDispatch(dependencies: Readonly<{
  apiKey?: string;
  segmentId?: string;
  claim: (signal: AbortSignal) => PromiseLike<{ data: unknown; error: unknown }>;
  finish: (lease: string, success: boolean, signal: AbortSignal) => PromiseLike<{ error: unknown }>;
  request?: (url: string, options: RequestInit) => Promise<Response>;
  reportFailure?: (stage: FailureStage, status?: number) => void;
}>) {
  const { apiKey, segmentId, claim, finish, request = fetch,
    reportFailure = (stage, status) => console.warn('Waitlist contact sync request failed', { stage, status }),
  } = dependencies;

  function fail(stage: FailureStage, status?: number): false {
    reportFailure(stage, status);
    return false;
  }

  async function sync(job: SyncJob, signal: AbortSignal): Promise<boolean> {
    const options = { signal, redirect: 'error' as const, headers: {
      Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json',
    } };
    // Match Resend's documented address path while encoding URL delimiters.
    const addressPath = encodeURIComponent(job.email).replace(/%40/gu, '@').replace(/%2B/gu, '+');
    const addressUrl = `${contactsEndpoint}/${addressPath}`;
    let lookup = await request(addressUrl, options);
    if (lookup.status === 404) {
      if (!job.subscribed) return true;
      // Omit the global unsubscribe field. A concurrent existing contact must
      // retain its provider-side preference, which is checked again below.
      const created = await request(contactsEndpoint, { ...options, method: 'POST', body: JSON.stringify({ email: job.email }) });
      if (!created.ok && created.status !== 409) return fail('create', created.status);
      lookup = await request(addressUrl, options);
    }
    if (!lookup.ok) {
      if (lookup.status === 400) {
        const providerError = await lookup.json().catch(() => null) as { message?: unknown } | null;
        if (providerError?.message === 'API key is invalid') return fail('invalid_api_key', lookup.status);
      }
      return fail('lookup', lookup.status);
    }
    const { id, unsubscribed } = await lookup.json() as { id: unknown; unsubscribed: unknown };
    if (typeof id !== 'string' || !uuid.test(id) || typeof unsubscribed !== 'boolean') return fail('contact_response', lookup.status);
    if (job.subscribed && unsubscribed) return true;
    const updated = await request(`${contactsEndpoint}/${id}/segments/${segmentId}`, {
      ...options, method: job.subscribed ? 'POST' : 'DELETE',
    });
    if (updated.ok || (!job.subscribed && updated.status === 404)) return true;
    return fail('segment', updated.status);
  }

  return async (signal: AbortSignal): Promise<Outcome> => {
    if (!apiKey || !segmentId || !uuid.test(segmentId)) return 'unconfigured';
    try {
      const claimed = await claim(signal);
      if (claimed.error) return 'retry';
      const job = parseJob(claimed.data);
      if (!job) return 'no_contact';
      const synced = await sync(job, signal).catch(() => fail('request'));
      const recorded = await finish(job.lease_id, synced, signal);
      return synced && !recorded.error ? 'synced' : 'retry';
    } catch {
      return 'retry';
    }
  };
}
