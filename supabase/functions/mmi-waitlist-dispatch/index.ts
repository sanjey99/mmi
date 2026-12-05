// @ts-ignore Deno resolves this official SDK URL at deployment time.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { createWaitlistDispatchHandler } from './handler.ts';
import { createWaitlistMarketingDispatch } from './marketing.ts';

type EdgeDeno = Readonly<{
  env: { get: (name: string) => string | undefined };
  serve: (handler: (request: Request) => Promise<Response>) => void;
}>;
const { Deno } = globalThis as typeof globalThis & { Deno: EdgeDeno };
const url = Deno.env.get('SUPABASE_URL');
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const appOrigin = Deno.env.get('BILLING_APP_ORIGIN');
const client = url && serviceKey ? createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
}) : null;

Deno.serve(createWaitlistDispatchHandler({
  token: Deno.env.get('MMI_WAITLIST_DISPATCH_TOKEN'),
  resendKey: Deno.env.get('RESEND_API_KEY'),
  from: Deno.env.get('MMI_WAITLIST_FROM'),
  plansUrl: appOrigin ? `${appOrigin.replace(/\/$/u, '')}/plans` : undefined,
  claim: async signal => client
    ? await client.rpc('mmi_claim_billing_waitlist_offer').abortSignal(signal)
    : { data: null, error: true },
  markSent: async (id, signal) => client
    ? await client.rpc('mmi_mark_billing_waitlist_offer_sent', { p_offer_id: id }).abortSignal(signal)
    : { error: true },
  dispatchMarketing: createWaitlistMarketingDispatch({
    apiKey: Deno.env.get('MMI_WAITLIST_CONTACTS_API_KEY'),
    segmentId: Deno.env.get('MMI_WAITLIST_SEGMENT_ID'),
    claim: async signal => client
      ? await client.rpc('mmi_claim_waitlist_marketing_sync').abortSignal(signal)
      : { data: null, error: true },
    finish: async (id, success, signal) => client
      ? await client.rpc('mmi_finish_waitlist_marketing_sync', { p_lease_id: id, p_success: success }).abortSignal(signal)
      : { error: true },
  }),
}));
