\set ON_ERROR_STOP on
\if :{?apply_scoring_reserve}
  \ir ../../supabase/reconciliation/20261204_billing_scoring_reserve.sql
\endif

BEGIN;
UPDATE public.mmi_billing_settings SET enforce_access = true, protect_paid_scoring = true, checkout_seat_limit = 3 WHERE singleton;
UPDATE public.mmi_billing_accounts SET status = 'canceled' WHERE stripe_subscription IS NOT NULL;
UPDATE public.mmi_billing_accounts SET status = 'active', access_until = now() + interval '7 days',
  plan = CASE stripe_customer WHEN 'cus_fixture_1' THEN 'starter' WHEN 'cus_fixture_2' THEN 'plus' ELSE 'unlimited' END
WHERE stripe_customer IN ('cus_fixture_1', 'cus_fixture_2', 'cus_fixture_3');

INSERT INTO public.mmi_public_scoring_account_days (user_id, utc_day, response_count, attempt_count)
SELECT user_id, (now() AT TIME ZONE 'UTC')::date, 8, 20
FROM public.mmi_billing_accounts WHERE stripe_customer = 'cus_fixture_1';

DO $$
DECLARE
  v_requested public.mmi_public_scoring_limits := ROW(10, 20, 300, 10);
  v_limits public.mmi_public_scoring_limits;
  v_starter uuid := (SELECT user_id FROM public.mmi_billing_accounts WHERE stripe_customer = 'cus_fixture_1');
  v_plus uuid := (SELECT user_id FROM public.mmi_billing_accounts WHERE stripe_customer = 'cus_fixture_2');
  v_unlimited uuid := (SELECT user_id FROM public.mmi_billing_accounts WHERE stripe_customer = 'cus_fixture_3');
BEGIN
  v_limits := public.mmi_billing_scoring_limits(v_starter, now(), v_requested);
  ASSERT v_limits.responses_per_account_day = 15 AND v_limits.attempts_per_account_day = 30 AND v_limits.claims_per_day = 300;
  v_limits := public.mmi_billing_scoring_limits(v_plus, now(), v_requested);
  ASSERT v_limits.responses_per_account_day = 30 AND v_limits.attempts_per_account_day = 60 AND v_limits.claims_per_day = 300;
  v_limits := public.mmi_billing_scoring_limits(v_unlimited, now(), v_requested);
  ASSERT v_limits.claims_per_day = 230 AND v_limits.concurrent_claims = 8, 'Unlimited used another plan’s allocation';

  UPDATE public.mmi_billing_settings SET checkout_seat_limit = 4 WHERE singleton;
  v_limits := public.mmi_billing_scoring_limits(v_unlimited, now(), v_requested);
  ASSERT v_limits.claims_per_day = 170, 'A remaining seat lost its possible Plus allocation';

  UPDATE public.mmi_billing_settings SET enforce_access = false WHERE singleton;
  v_limits := public.mmi_billing_scoring_limits(v_unlimited, now(), v_requested);
  ASSERT v_limits = v_requested, 'The paid reserve changed beta allowances';
END $$;

-- At the highest lower-plan demand, reserve two attempts per advertised answer.
DELETE FROM public.mmi_public_scoring_account_days;
UPDATE public.mmi_billing_settings SET enforce_access = true, checkout_seat_limit = 50 WHERE singleton;
UPDATE public.mmi_billing_accounts
SET plan = 'plus', status = 'active', access_until = now() + interval '7 days',
  stripe_subscription = 'sub_' || stripe_customer, observed_at = now()
WHERE substring(stripe_customer from '[0-9]+$')::integer BETWEEN 1 AND 50
  AND stripe_customer <> 'cus_fixture_3';

DO $$
DECLARE
  v_limits public.mmi_public_scoring_limits;
  v_unlimited uuid := (SELECT user_id FROM public.mmi_billing_accounts WHERE stripe_customer = 'cus_fixture_3');
BEGIN
  ASSERT (SELECT count(*) FROM public.mmi_billing_accounts WHERE status = 'active' AND plan = 'plus') = 49;
  v_limits := public.mmi_billing_scoring_limits(v_unlimited, now(), ROW(10, 20, 500, 10));
  ASSERT v_limits.claims_per_day = 0, 'The 500-attempt pool has no capacity left for Unlimited';
  v_limits := public.mmi_billing_scoring_limits(v_unlimited, now(), ROW(10, 20, 3000, 10));
  ASSERT v_limits.claims_per_day = 60 AND v_limits.concurrent_claims = 8,
    'An Unlimited account alongside 49 Plus subscribers can use 60 attempts';

  UPDATE public.mmi_billing_accounts SET plan = 'plus' WHERE user_id = v_unlimited;
  INSERT INTO public.profiles (id, is_admin) VALUES (v_unlimited, true)
  ON CONFLICT (id) DO UPDATE SET is_admin = true;
  v_limits := public.mmi_billing_scoring_limits(v_unlimited, now(), ROW(10, 20, 3000, 10));
  ASSERT v_limits.claims_per_day = 0,
    'All 50 Plus subscriptions reserve the entire 3,000-attempt pool';
END $$;
ROLLBACK;
