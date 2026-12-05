\set ON_ERROR_STOP on
\if :{?apply_marketing}
  \ir ../../supabase/reconciliation/20261204_billing_waitlist_marketing.sql
\endif

BEGIN;
DO $$
DECLARE
  first_job record;
  removal record;
BEGIN
  SELECT * INTO STRICT first_job FROM public.mmi_claim_waitlist_marketing_sync();
  ASSERT first_job.email = 'joined@example.test' AND first_job.subscribed;
  ASSERT NOT EXISTS (SELECT 1 FROM public.mmi_claim_waitlist_marketing_sync());

  -- A withdrawal while the old request is in flight must survive its acknowledgement.
  UPDATE public.mmi_billing_waitlist SET marketing_opt_in = false, marketing_opt_in_at = NULL
  WHERE email = 'joined@example.test';
  PERFORM public.mmi_finish_waitlist_marketing_sync(first_job.lease_id, true);
  SELECT * INTO STRICT removal FROM public.mmi_claim_waitlist_marketing_sync();
  ASSERT removal.email = first_job.email AND NOT removal.subscribed AND removal.lease_id <> first_job.lease_id;
  PERFORM public.mmi_finish_waitlist_marketing_sync(removal.lease_id, false);
  ASSERT NOT EXISTS (SELECT 1 FROM public.mmi_claim_waitlist_marketing_sync()), 'Failed jobs must back off';
  UPDATE public.mmi_waitlist_marketing_outbox SET next_attempt_at = now() - interval '1 minute';
  SELECT * INTO STRICT removal FROM public.mmi_claim_waitlist_marketing_sync();
  PERFORM public.mmi_finish_waitlist_marketing_sync(removal.lease_id, true);
  ASSERT NOT EXISTS (SELECT 1 FROM public.mmi_waitlist_marketing_outbox), 'Consented removal must clear the stored address';
  ASSERT NOT has_function_privilege('authenticated', 'public.mmi_claim_waitlist_marketing_sync()', 'EXECUTE');
END $$;
ROLLBACK;
