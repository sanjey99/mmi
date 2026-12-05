\set ON_ERROR_STOP on
DO $$ BEGIN
  ASSERT current_database() = 'mmi_billing_seat_proof';
  ASSERT inet_server_addr() IS NULL;
  ASSERT current_setting('app.mmi_billing_seat_proof', true) = 'local_only';
  ASSERT to_regclass('public.mmi_billing_accounts') IS NULL;
END $$;

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;
CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_admin boolean NOT NULL DEFAULT false);
CREATE TABLE public.mmi_public_scoring_limits (
  responses_per_account_day integer, attempts_per_account_day integer, claims_per_day integer, concurrent_claims integer
);
CREATE TABLE public.mmi_public_scoring_account_days (
  user_id uuid NOT NULL, utc_day date NOT NULL, response_count integer NOT NULL, attempt_count integer NOT NULL,
  PRIMARY KEY (user_id, utc_day)
);
\ir ../../supabase/reconciliation/20261204_hosted_billing_baseline.sql
\if :{?apply_capacity}
  \ir ../../supabase/reconciliation/20261204_billing_checkout_seats.sql
\endif
\if :{?apply_waitlist}
  \ir ../../supabase/reconciliation/20261204_billing_waitlist.sql
\endif

INSERT INTO auth.users SELECT gen_random_uuid() FROM generate_series(1, 61);
INSERT INTO public.mmi_billing_accounts (user_id, stripe_customer)
SELECT id, 'cus_fixture_' || row_number() OVER (ORDER BY id) FROM auth.users;
UPDATE public.mmi_billing_accounts SET stripe_subscription = 'sub_' || stripe_customer,
  status = 'active', plan = 'starter', access_until = now() + interval '1 month', observed_at = now()
WHERE substring(stripe_customer from '[0-9]+$')::integer <= 49;

CREATE FUNCTION pg_temp.reserve(p_number integer, p_trial boolean DEFAULT false) RETURNS jsonb
LANGUAGE sql AS $$
  SELECT public.mmi_reserve_billing_checkout(user_id, 'starter', p_trial, repeat('e', 64), 'price_Fixture')
  FROM public.mmi_billing_accounts WHERE stripe_customer = 'cus_fixture_' || p_number;
$$;

SET ROLE service_role;
DO $$
DECLARE
  v_checkout uuid;
BEGIN
  ASSERT pg_temp.reserve(1)->>'result' = 'manage_subscription';
  SELECT (pg_temp.reserve(50, true)->'checkout'->>'id')::uuid INTO v_checkout;
  ASSERT v_checkout IS NOT NULL;
  ASSERT pg_temp.reserve(50, true)->>'result' = 'existing';
  ASSERT pg_temp.reserve(51)->>'result' = 'waitlist';
  ASSERT NOT EXISTS (
    SELECT 1 FROM public.mmi_billing_checkouts c JOIN public.mmi_billing_accounts a ON a.user_id = c.user_id
    WHERE a.stripe_customer = 'cus_fixture_51'
  );
  ASSERT public.mmi_claim_billing_trial(v_checkout, repeat('c', 64));
  PERFORM public.mmi_sync_billing_subscription(v_checkout, 'cus_fixture_50', 'sub_trial_fixture', 'starter',
    'trialing', now() + interval '7 days', now());
  ASSERT pg_temp.reserve(51)->>'result' = 'waitlist';
END $$;
RESET ROLE;

-- Past-due plans can recover without checkout. A stale period alone never frees a seat.
UPDATE public.mmi_billing_accounts SET status = 'past_due', access_until = now() - interval '1 day'
WHERE stripe_customer = 'cus_fixture_1';
DO $$ BEGIN ASSERT pg_temp.reserve(51)->>'result' = 'waitlist'; END $$;

UPDATE public.mmi_billing_accounts SET status = 'canceled' WHERE stripe_customer = 'cus_fixture_1';
DO $$ DECLARE v_checkout uuid; BEGIN
  SELECT (pg_temp.reserve(51)->'checkout'->>'id')::uuid INTO v_checkout;
  ASSERT v_checkout IS NOT NULL;
  ASSERT pg_temp.reserve(52)->>'result' = 'waitlist';
  PERFORM public.mmi_expire_billing_checkout(v_checkout);
END $$;

DO $$ BEGIN
  ASSERT NOT has_function_privilege('authenticated', 'public.mmi_reserve_billing_checkout(uuid,text,boolean,text,text)', 'execute');
  ASSERT NOT has_function_privilege('anon', 'public.mmi_reserve_billing_checkout(uuid,text,boolean,text,text)', 'execute');
END $$;

\if :{?test_waitlist}
UPDATE auth.users SET email = 'joined@example.test', email_confirmed_at = now()
WHERE id = (SELECT user_id FROM public.mmi_billing_accounts WHERE stripe_customer = 'cus_fixture_52');
UPDATE auth.users SET email = 'pending@example.test'
WHERE id = (SELECT user_id FROM public.mmi_billing_accounts WHERE stripe_customer = 'cus_fixture_53');

SELECT set_config('request.jwt.claim.sub', user_id::text, false)
FROM public.mmi_billing_accounts WHERE stripe_customer = 'cus_fixture_53';
SET ROLE authenticated;
DO $$ BEGIN
  BEGIN
    PERFORM public.join_mmi_billing_waitlist(false);
    RAISE EXCEPTION 'Unconfirmed address joined the waitlist';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;

SELECT set_config('request.jwt.claim.sub', user_id::text, false)
FROM public.mmi_billing_accounts WHERE stripe_customer = 'cus_fixture_52';
SET ROLE authenticated;
DO $$ BEGIN
  PERFORM public.join_mmi_billing_waitlist(false);
  PERFORM public.join_mmi_billing_waitlist(true);
  ASSERT NOT has_table_privilege('authenticated', 'public.mmi_billing_waitlist', 'SELECT');
  ASSERT NOT has_table_privilege('authenticated', 'public.mmi_billing_waitlist', 'UPDATE');
END $$;
RESET ROLE;

DO $$ BEGIN
  ASSERT (SELECT count(*) FROM public.mmi_billing_waitlist) = 1;
  ASSERT (SELECT email = 'joined@example.test' AND marketing_opt_in FROM public.mmi_billing_waitlist);
  ASSERT NOT has_function_privilege('anon', 'public.join_mmi_billing_waitlist(boolean)', 'execute');
END $$;
\endif
