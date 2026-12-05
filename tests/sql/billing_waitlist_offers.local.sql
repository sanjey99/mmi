\set ON_ERROR_STOP on
\if :{?apply_offers}
  \ir ../../supabase/reconciliation/20261204_billing_waitlist_offers.sql
\endif

BEGIN;
CREATE FUNCTION pg_temp.reserve(p_number integer) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.mmi_reserve_billing_checkout(user_id, 'starter', false, repeat('e', 64), 'price_Fixture')
  FROM public.mmi_billing_accounts WHERE stripe_customer = 'cus_fixture_' || p_number;
$$;
UPDATE public.mmi_billing_settings SET waitlist_offers_enabled = true WHERE singleton;
SAVEPOINT empty_queue;
DELETE FROM public.mmi_billing_waitlist;
UPDATE auth.users SET email = 'early@example.test', email_confirmed_at = now()
WHERE id = (SELECT user_id FROM public.mmi_billing_accounts WHERE stripe_customer = 'cus_fixture_54');
SELECT set_config('request.jwt.claim.sub', user_id::text, true)
FROM public.mmi_billing_accounts WHERE stripe_customer = 'cus_fixture_54';
SET LOCAL ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM public.join_mmi_billing_waitlist(false);
    RAISE EXCEPTION 'Premature waitlist enrollment blocked normal checkout';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL;
  END;
END $$;
ROLLBACK TO empty_queue;

UPDATE auth.users SET email = 'second@example.test', email_confirmed_at = now()
WHERE id = (SELECT user_id FROM public.mmi_billing_accounts WHERE stripe_customer = 'cus_fixture_53');
INSERT INTO public.mmi_billing_waitlist (user_id, email, joined_at)
SELECT user_id, 'second@example.test', now() + interval '1 second'
FROM public.mmi_billing_accounts WHERE stripe_customer = 'cus_fixture_53';

DO $$
DECLARE
  first_offer record;
  second_offer record;
  checkout_id uuid;
BEGIN
  ASSERT pg_temp.reserve(54)->>'result' = 'waitlist', 'A new customer jumped the queue';
  ASSERT pg_temp.reserve(52)->>'result' = 'waitlist', 'Queue entry alone granted checkout';
  SELECT * INTO STRICT first_offer FROM public.mmi_claim_billing_waitlist_offer();
  ASSERT first_offer.email = 'joined@example.test', 'FIFO order was lost';
  ASSERT first_offer.expires_at > now() AND first_offer.expires_at <= now() + interval '24 hours 10 seconds';
  ASSERT (SELECT o.offer_id FROM public.mmi_claim_billing_waitlist_offer() o) = first_offer.offer_id,
    'Retry created a second offer for the same seat';
  PERFORM public.mmi_mark_billing_waitlist_offer_sent(first_offer.offer_id);
  ASSERT NOT EXISTS (SELECT 1 FROM public.mmi_claim_billing_waitlist_offer()), 'A held seat was offered twice';
  ASSERT pg_temp.reserve(53)->>'result' = 'waitlist';

  checkout_id := (pg_temp.reserve(52)->'checkout'->>'id')::uuid;
  ASSERT checkout_id IS NOT NULL, 'Offer holder could not reserve the seat';
  ASSERT pg_temp.reserve(54)->>'result' = 'waitlist';
  PERFORM public.mmi_expire_billing_checkout(checkout_id);
  SELECT * INTO STRICT second_offer FROM public.mmi_claim_billing_waitlist_offer();
  ASSERT second_offer.email = 'second@example.test';

  UPDATE public.mmi_billing_waitlist SET offer_expires_at = now() - interval '1 minute'
  WHERE offer_id = second_offer.offer_id;
  ASSERT pg_temp.reserve(54)->>'result' = 'new', 'Expired offer failed to release the seat';
  ASSERT NOT has_function_privilege('authenticated', 'public.mmi_claim_billing_waitlist_offer()', 'EXECUTE');
  ASSERT NOT has_function_privilege('anon', 'public.mmi_mark_billing_waitlist_offer_sent(uuid)', 'EXECUTE');
END $$;
ROLLBACK;
