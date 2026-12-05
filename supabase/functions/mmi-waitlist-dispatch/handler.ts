const tokenPattern = /^[a-f0-9]{64}$/u;
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const resendEndpoint = 'https://api.resend.com/emails';

type Dependencies = Readonly<{
  token?: string;
  resendKey?: string;
  from?: string;
  plansUrl?: string;
  claim: (signal: AbortSignal) => PromiseLike<{ data: unknown; error: unknown }>;
  markSent: (offerId: string, signal: AbortSignal) => PromiseLike<{ error: unknown }>;
  dispatchMarketing?: (signal: AbortSignal) => Promise<'unconfigured' | 'no_contact' | 'synced' | 'retry'>;
  request?: (url: string, options: RequestInit) => Promise<Response>;
  now?: () => number;
}>;

type Offer = Readonly<{ offer_id: string; email: string; expires_at: string }>;

function offerFrom(data: unknown, now: number): Offer | null {
  if (!Array.isArray(data) || data.length > 1) throw new Error('Invalid waitlist response');
  if (data.length === 0) return null;
  const { offer_id, email, expires_at } = (data[0] ?? {}) as Partial<Offer>;
  if (typeof offer_id !== 'string' || !uuidPattern.test(offer_id)
      || typeof email !== 'string' || email.length > 320 || !/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/u.test(email)
      || typeof expires_at !== 'string' || !(Date.parse(expires_at) > now)) {
    throw new Error('Invalid waitlist offer');
  }
  return { offer_id, email, expires_at };
}

async function matchesToken(actual: string, expected: string): Promise<boolean> {
  const encode = (value: string) => new TextEncoder().encode(value);
  const [left, right] = await Promise.all([
    crypto.subtle.digest('SHA-256', encode(actual)), crypto.subtle.digest('SHA-256', encode(expected)),
  ]).then(buffers => buffers.map(buffer => new Uint8Array(buffer)));
  let different = 0;
  for (let i = 0; i < left.length; i++) different |= left[i] ^ right[i];
  return different === 0;
}

function plansLink(value: string | undefined): string | null {
  try {
    const url = new URL(value ?? '');
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
      && url.pathname === '/plans' ? url.href : null;
  } catch {
    return null;
  }
}

export function createWaitlistDispatchHandler(dependencies: Dependencies) {
  const { token, resendKey, from, claim, markSent, dispatchMarketing, request = fetch, now = Date.now } = dependencies;
  const plansUrl = plansLink(dependencies.plansUrl);
  const respond = (status: number, outcome: string) => Response.json({ outcome }, {
    status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });

  return async (incoming: Request) => {
    if (incoming.method !== 'POST') return respond(405, 'method_not_allowed');
    if (!token || !tokenPattern.test(token)) return respond(503, 'unconfigured');
    const supplied = incoming.headers.get('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/u)?.[1];
    if (!supplied || !await matchesToken(supplied, token)) return respond(401, 'unauthorized');

    try {
      const signal = AbortSignal.timeout(12_000);
      const queue = new URL(incoming.url).searchParams.get('queue');
      if (queue === 'marketing') {
        const outcome = await dispatchMarketing?.(signal) ?? 'unconfigured';
        return respond(outcome === 'synced' || outcome === 'no_contact' ? 200 : 503, outcome);
      }
      if (queue !== null) return respond(400, 'invalid_queue');
      if (!resendKey || !from || !plansUrl) return respond(503, 'unconfigured');
      const result = await claim(signal);
      if (result.error) return respond(503, 'retry');
      const offer = offerFrom(result.data, now());
      if (!offer) return respond(200, 'no_offer');

      const accepted = await request(resendEndpoint, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `mmi-waitlist/${offer.offer_id}`,
        },
        body: JSON.stringify({
          from,
          to: [offer.email],
          subject: 'Your Interview Station place is available',
          text: `A paid place is available on Interview Station. Sign in and choose a plan at ${plansUrl}.\n\nYour place is held until ${offer.expires_at}. If you decide to pass, it will go to the next person on the waitlist.`,
        }),
      });
      if (!accepted.ok) return respond(503, 'retry');
      const acknowledgement = await markSent(offer.offer_id, signal);
      return acknowledgement.error ? respond(503, 'retry') : respond(200, 'sent');
    } catch {
      return respond(503, 'retry');
    }
  };
}
