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
CREATE SCHEMA cron;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz);
CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_admin boolean NOT NULL DEFAULT false);
CREATE TABLE public.mmi_public_scoring_limits (
  responses_per_account_day integer,
  attempts_per_account_day integer,
  claims_per_day integer,
  concurrent_claims integer
);
CREATE TABLE cron.job (
  jobid bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  jobname text UNIQUE,
  schedule text,
  command text,
  active boolean NOT NULL DEFAULT true
);
CREATE FUNCTION cron.schedule(text, text, text) RETURNS bigint LANGUAGE sql AS $$
  INSERT INTO cron.job(jobname, schedule, command) VALUES ($1, $2, $3) RETURNING jobid;
$$;

\ir ../../supabase/reconciliation/20261204_hosted_billing_baseline.sql

INSERT INTO auth.users(id) VALUES
  ('00000000-0000-4000-8000-000000000201'),
  ('00000000-0000-4000-8000-000000000202'),
  ('00000000-0000-4000-8000-000000000203'),
  ('00000000-0000-4000-8000-000000000204'),
  ('00000000-0000-4000-8000-000000000205'),
  ('00000000-0000-4000-8000-000000000206'),
  ('00000000-0000-4000-8000-000000000207'),
  ('00000000-0000-4000-8000-000000000208');
INSERT INTO public.mmi_billing_accounts(user_id, stripe_customer) VALUES
  ('00000000-0000-4000-8000-000000000201', 'cus_retention_target'),
  ('00000000-0000-4000-8000-000000000202', 'cus_retention_boundary'),
  ('00000000-0000-4000-8000-000000000203', 'cus_retention_control'),
  ('00000000-0000-4000-8000-000000000204', 'cus_retention_after_cutoff'),
  ('00000000-0000-4000-8000-000000000205', 'cus_retention_replay_match'),
  ('00000000-0000-4000-8000-000000000206', 'cus_retention_stale_open'),
  ('00000000-0000-4000-8000-000000000207', 'cus_retention_rejected'),
  ('00000000-0000-4000-8000-000000000208', 'cus_retention_nontrial');
INSERT INTO public.mmi_billing_checkouts(id, user_id, plan, trial, email_digest, price) VALUES
  ('10000000-0000-4000-8000-000000000201', '00000000-0000-4000-8000-000000000201', 'starter', true, repeat('a', 64), 'price_Retention'),
  ('10000000-0000-4000-8000-000000000202', '00000000-0000-4000-8000-000000000202', 'starter', true, repeat('b', 64), 'price_Retention'),
  ('10000000-0000-4000-8000-000000000203', '00000000-0000-4000-8000-000000000203', 'starter', true, repeat('c', 64), 'price_Retention'),
  ('10000000-0000-4000-8000-000000000204', '00000000-0000-4000-8000-000000000204', 'starter', true, repeat('d', 64), 'price_Retention'),
  ('10000000-0000-4000-8000-000000000205', '00000000-0000-4000-8000-000000000205', 'starter', true, repeat('e', 64), 'price_Retention'),
  ('10000000-0000-4000-8000-000000000206', '00000000-0000-4000-8000-000000000206', 'starter', true, repeat('f', 64), 'price_Retention'),
  ('10000000-0000-4000-8000-000000000207', '00000000-0000-4000-8000-000000000207', 'starter', true, repeat('0', 64), 'price_Retention'),
  ('10000000-0000-4000-8000-000000000208', '00000000-0000-4000-8000-000000000208', 'starter', false, repeat('1', 64), 'price_Retention');
SELECT public.mmi_claim_billing_trial('10000000-0000-4000-8000-000000000201', repeat('d', 64));
SELECT public.mmi_claim_billing_trial('10000000-0000-4000-8000-000000000202', repeat('e', 64));
SELECT public.mmi_claim_billing_trial('10000000-0000-4000-8000-000000000203', repeat('f', 64));
SELECT public.mmi_claim_billing_trial('10000000-0000-4000-8000-000000000204', repeat('0', 64));

UPDATE public.mmi_billing_checkouts
SET created_at = '2026-06-14 03:17:00+00',
    expires_at = '2026-06-14 05:17:00+00',
    state = CASE id
      WHEN '10000000-0000-4000-8000-000000000207'::uuid THEN 'rejected'
      WHEN '10000000-0000-4000-8000-000000000208'::uuid THEN 'complete'
      ELSE state
    END
WHERE id IN (
  '10000000-0000-4000-8000-000000000206',
  '10000000-0000-4000-8000-000000000207',
  '10000000-0000-4000-8000-000000000208'
);

-- The first two claims simulate account closures. The control stays linked to
-- an active subscription and its completed checkout: cleanup must not retain
-- its digests, but a digest-free checkout marker must preserve webhook replay.
DELETE FROM auth.users WHERE id IN (
  '00000000-0000-4000-8000-000000000201',
  '00000000-0000-4000-8000-000000000202'
);
UPDATE public.mmi_billing_accounts
SET stripe_subscription = 'sub_retention_control',
    plan = 'starter',
    status = 'active',
    access_until = '2027-06-10 03:17:00+00',
    observed_at = '2026-12-11 03:17:00+00'
WHERE user_id = '00000000-0000-4000-8000-000000000203';
UPDATE public.mmi_billing_trial_claims
SET claimed_at = CASE attempt_id
  WHEN '10000000-0000-4000-8000-000000000201'::uuid THEN '2026-06-14 03:16:59.999999+00'
  WHEN '10000000-0000-4000-8000-000000000204'::uuid THEN '2026-06-14 03:17:00.000001+00'
  ELSE '2026-06-14 03:17:00+00'::timestamptz
END::timestamptz;

\ir ../../supabase/migrations/20261211001000_mmi_billing_trial_claim_retention.sql

DO $claim_replay$
BEGIN
  ASSERT public.mmi_claim_billing_trial(
    '10000000-0000-4000-8000-000000000205', repeat('2', 64)
  );
  ASSERT public.mmi_claim_billing_trial(
    '10000000-0000-4000-8000-000000000205', repeat('2', 64)
  ), 'The matching card digest must remain idempotent before cleanup';
  ASSERT NOT public.mmi_claim_billing_trial(
    '10000000-0000-4000-8000-000000000205', repeat('3', 64)
  ), 'A non-matching card digest must not be accepted before cleanup';
  ASSERT (SELECT state = 'rejected' FROM public.mmi_billing_checkouts
    WHERE id = '10000000-0000-4000-8000-000000000205');
END;
$claim_replay$;

DO $proof$
DECLARE
  v_now timestamptz := '2026-12-11 03:17:00+00';
BEGIN
  ASSERT public.purge_expired_mmi_billing_trial_claims(v_now) = 3;
  ASSERT NOT EXISTS (
    SELECT 1 FROM public.mmi_billing_trial_claims
    WHERE attempt_id = '10000000-0000-4000-8000-000000000201'
  );
  ASSERT NOT EXISTS (
    SELECT 1 FROM public.mmi_billing_trial_claims
    WHERE attempt_id = '10000000-0000-4000-8000-000000000202'
  ), 'The exact 180-day boundary must be deleted';
  ASSERT NOT EXISTS (
    SELECT 1 FROM public.mmi_billing_trial_claims
    WHERE attempt_id = '10000000-0000-4000-8000-000000000203'
  ), 'Active subscriptions must not retain trial digests beyond 180 days';
  ASSERT EXISTS (
    SELECT 1 FROM public.mmi_billing_trial_claims
    WHERE attempt_id = '10000000-0000-4000-8000-000000000204'
  ), 'A claim one microsecond newer than the cutoff must be retained';
  ASSERT (SELECT state = 'expired' AND email_digest IS NULL
    FROM public.mmi_billing_checkouts
    WHERE id = '10000000-0000-4000-8000-000000000206'),
    'A stale unclaimed checkout must expire before its digest is scrubbed';
  ASSERT (SELECT email_digest IS NULL FROM public.mmi_billing_checkouts
    WHERE id = '10000000-0000-4000-8000-000000000207'),
    'Old rejected checkout digests must be scrubbed';
  ASSERT (SELECT email_digest IS NULL FROM public.mmi_billing_checkouts
    WHERE id = '10000000-0000-4000-8000-000000000208'),
    'Old non-trial checkout digests must be scrubbed';
  ASSERT (SELECT count(*) FROM public.mmi_billing_accounts
    WHERE user_id = '00000000-0000-4000-8000-000000000203') = 1;
  ASSERT (SELECT count(*) FROM public.mmi_billing_checkouts
    WHERE id = '10000000-0000-4000-8000-000000000203') = 1;
  ASSERT (SELECT email_digest IS NULL AND trial_authorized_at IS NOT NULL
    FROM public.mmi_billing_checkouts
    WHERE id = '10000000-0000-4000-8000-000000000203'),
    'The linked checkout must be scrubbed but retain only the replay marker';
  ASSERT public.mmi_claim_billing_trial(
    '10000000-0000-4000-8000-000000000203', repeat('9', 64)
  ), 'The marker must preserve replay after the claim digest is purged';
  PERFORM public.mmi_sync_billing_subscription(
    '10000000-0000-4000-8000-000000000203',
    'cus_retention_control',
    'sub_retention_control',
    'starter',
    'active',
    '2027-06-10 03:17:00+00',
    '2026-12-11 03:17:00+00'
  );
  ASSERT (SELECT last_completed_at IS NULL
    FROM public.mmi_billing_trial_claim_retention_job_health WHERE singleton);
  PERFORM public.purge_expired_mmi_billing_trial_claims_internal();
  ASSERT (SELECT last_completed_at IS NOT NULL
    FROM public.mmi_billing_trial_claim_retention_job_health WHERE singleton);
  ASSERT NOT has_function_privilege('public', 'public.purge_expired_mmi_billing_trial_claims(timestamp with time zone)', 'EXECUTE');
  ASSERT NOT has_function_privilege('anon', 'public.purge_expired_mmi_billing_trial_claims(timestamp with time zone)', 'EXECUTE');
  ASSERT NOT has_function_privilege('authenticated', 'public.purge_expired_mmi_billing_trial_claims(timestamp with time zone)', 'EXECUTE');
  ASSERT NOT has_function_privilege('service_role', 'public.purge_expired_mmi_billing_trial_claims(timestamp with time zone)', 'EXECUTE');
  ASSERT NOT has_function_privilege('public', 'public.purge_expired_mmi_billing_trial_claims_internal()', 'EXECUTE');
  ASSERT NOT has_function_privilege('anon', 'public.purge_expired_mmi_billing_trial_claims_internal()', 'EXECUTE');
  ASSERT NOT has_function_privilege('authenticated', 'public.purge_expired_mmi_billing_trial_claims_internal()', 'EXECUTE');
  ASSERT NOT has_function_privilege('service_role', 'public.purge_expired_mmi_billing_trial_claims_internal()', 'EXECUTE');
  ASSERT (SELECT count(*) FROM cron.job
    WHERE jobname = 'mmi-purge-billing-trial-claims'
      AND schedule = '17 3 * * *'
      AND command = 'SELECT public.purge_expired_mmi_billing_trial_claims_internal();'
      AND active) = 1;
END;
$proof$;
