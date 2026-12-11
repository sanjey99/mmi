-- Retain trial-eligibility identifiers for the approved 180 days from claim.
-- The checkout replay marker intentionally contains no email or card digest.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $preflight$
DECLARE
  v_required_table text;
BEGIN
  FOREACH v_required_table IN ARRAY ARRAY[
    'public.mmi_billing_trial_claims',
    'public.mmi_billing_checkouts',
    'public.mmi_billing_accounts',
    'cron.job'
  ] LOOP
    IF to_regclass(v_required_table) IS NULL THEN
      RAISE EXCEPTION 'Missing required billing relation: %', v_required_table;
    END IF;
  END LOOP;
  IF to_regprocedure('cron.schedule(text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'Missing required cron.schedule(text,text,text)';
  END IF;
  IF coalesce(current_setting('cron.timezone', true), 'GMT') NOT IN ('UTC', 'GMT', 'Etc/UTC') THEN
    RAISE EXCEPTION 'Unexpected pg_cron timezone';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_attribute
    WHERE attrelid = 'public.mmi_billing_checkouts'::regclass
      AND attname IN ('email_digest', 'trial_authorized_at')
      AND attnum > 0
      AND NOT attisdropped
    GROUP BY attrelid
    HAVING count(*) = 2
  ) THEN
    RAISE EXCEPTION 'Trial-retention checkout columns already exist';
  END IF;
  IF to_regclass('public.mmi_billing_trial_claim_retention_job_health') IS NOT NULL
    OR to_regprocedure('public.purge_expired_mmi_billing_trial_claims(timestamp with time zone)') IS NOT NULL
    OR to_regprocedure('public.purge_expired_mmi_billing_trial_claims_internal()') IS NOT NULL
    OR EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'mmi-purge-billing-trial-claims') THEN
    RAISE EXCEPTION 'Trial-retention objects already exist';
  END IF;
END;
$preflight$;

ALTER TABLE public.mmi_billing_checkouts
  ADD COLUMN trial_authorized_at timestamptz,
  ALTER COLUMN email_digest DROP NOT NULL;

-- Existing authorized trials retain only a timestamp so their provider events
-- can still replay after the corresponding digest rows are purged.
UPDATE public.mmi_billing_checkouts AS checkout
SET trial_authorized_at = claim.claimed_at
FROM public.mmi_billing_trial_claims AS claim
WHERE claim.attempt_id = checkout.id
  AND checkout.trial
  AND checkout.trial_authorized_at IS NULL;

CREATE INDEX mmi_billing_trial_claims_claimed_at_idx
  ON public.mmi_billing_trial_claims(claimed_at);

CREATE TABLE public.mmi_billing_trial_claim_retention_job_health (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  last_completed_at timestamptz,
  last_deleted_count integer NOT NULL DEFAULT 0 CHECK (last_deleted_count >= 0)
);
ALTER TABLE public.mmi_billing_trial_claim_retention_job_health ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mmi_billing_trial_claim_retention_job_health FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO public.mmi_billing_trial_claim_retention_job_health(singleton) VALUES (true);

CREATE OR REPLACE FUNCTION public.mmi_claim_billing_trial(p_attempt uuid, p_card text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_checkout public.mmi_billing_checkouts;
  v_claimed_at timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO STRICT v_checkout FROM public.mmi_billing_checkouts WHERE id = p_attempt;
  PERFORM 1 FROM public.mmi_billing_accounts WHERE user_id = v_checkout.user_id FOR UPDATE;
  SELECT * INTO STRICT v_checkout FROM public.mmi_billing_checkouts WHERE id = p_attempt FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM public.mmi_billing_trial_claims
    WHERE attempt_id = p_attempt AND card_digest = p_card
  ) THEN
    UPDATE public.mmi_billing_checkouts
    SET trial_authorized_at = v_claimed_at
    WHERE id = p_attempt AND trial_authorized_at IS NULL;
    RETURN true;
  END IF;
  -- Once the matching claim has been purged, the restricted checkout marker
  -- is the only remaining idempotency proof. While a claim exists, its card
  -- digest must still match exactly.
  IF v_checkout.trial_authorized_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.mmi_billing_trial_claims WHERE attempt_id = p_attempt) THEN
    RETURN true;
  END IF;
  IF NOT v_checkout.trial OR v_checkout.state <> 'open' OR v_checkout.email_digest IS NULL THEN RETURN false; END IF;
  INSERT INTO public.mmi_billing_trial_claims(attempt_id, user_id, email_digest, card_digest, claimed_at)
    VALUES(v_checkout.id, v_checkout.user_id, v_checkout.email_digest, p_card, v_claimed_at)
    ON CONFLICT DO NOTHING;
  IF FOUND THEN
    UPDATE public.mmi_billing_checkouts
    SET trial_authorized_at = v_claimed_at
    WHERE id = p_attempt AND trial_authorized_at IS NULL;
    RETURN true;
  END IF;
  UPDATE public.mmi_billing_checkouts SET state = 'rejected' WHERE id = p_attempt;
  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION public.mmi_expire_billing_checkout(p_attempt uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE v_user uuid;
BEGIN
  SELECT user_id INTO STRICT v_user FROM public.mmi_billing_checkouts WHERE id = p_attempt;
  PERFORM 1 FROM public.mmi_billing_accounts WHERE user_id = v_user FOR UPDATE;
  UPDATE public.mmi_billing_checkouts
  SET state = 'expired'
  WHERE id = p_attempt
    AND state = 'open'
    AND (NOT trial OR trial_authorized_at IS NULL);
END;
$function$;

CREATE OR REPLACE FUNCTION public.mmi_sync_billing_subscription(
  p_attempt uuid,
  p_customer text,
  p_subscription text,
  p_plan text,
  p_status text,
  p_access_until timestamptz,
  p_observed_at timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_checkout public.mmi_billing_checkouts;
  v_account public.mmi_billing_accounts;
BEGIN
  SELECT * INTO STRICT v_checkout FROM public.mmi_billing_checkouts WHERE id = p_attempt;
  SELECT * INTO STRICT v_account FROM public.mmi_billing_accounts WHERE user_id = v_checkout.user_id FOR UPDATE;
  SELECT * INTO STRICT v_checkout FROM public.mmi_billing_checkouts WHERE id = p_attempt FOR UPDATE;
  IF v_account.stripe_customer IS DISTINCT FROM p_customer THEN RAISE EXCEPTION 'billing customer mismatch'; END IF;
  IF v_checkout.trial AND v_checkout.trial_authorized_at IS NULL THEN
    RAISE EXCEPTION 'trial was not authorized';
  END IF;
  IF v_account.stripe_subscription IS DISTINCT FROM p_subscription THEN
    -- A late event for a prior checkout cannot replace the current subscription.
    IF v_checkout.state <> 'open'
      OR (v_account.stripe_subscription IS NOT NULL AND v_account.status NOT IN ('canceled', 'incomplete_expired')) THEN
      RETURN;
    END IF;
  ELSIF v_account.observed_at > p_observed_at THEN
    RETURN;
  END IF;
  UPDATE public.mmi_billing_accounts
  SET stripe_subscription = p_subscription,
      plan = p_plan,
      status = p_status,
      access_until = p_access_until,
      observed_at = p_observed_at
  WHERE user_id = v_account.user_id;
  UPDATE public.mmi_billing_checkouts SET state = 'complete' WHERE id = p_attempt AND state = 'open';
END;
$function$;

CREATE FUNCTION public.purge_expired_mmi_billing_trial_claims(p_now timestamptz)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_deleted integer;
BEGIN
  IF p_now IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'billing_trial_claim_purge_time_required';
  END IF;

  -- Expire abandoned, unauthorized trial checkouts before scrubbing their
  -- digest. An already authorized trial stays open for provider replay and
  -- has only its marker.
  UPDATE public.mmi_billing_checkouts
  SET state = 'expired'
  WHERE trial
    AND state = 'open'
    AND created_at <= p_now - interval '180 days'
    AND trial_authorized_at IS NULL;

  -- Scrub every old checkout copy, including non-trial, rejected and abandoned
  -- checkouts. A trial claim can be later than checkout creation, so its claim
  -- date is also an eligibility boundary for its matching checkout copy.
  UPDATE public.mmi_billing_checkouts AS checkout
  SET email_digest = NULL
  WHERE checkout.email_digest IS NOT NULL
    AND (
      checkout.created_at <= p_now - interval '180 days'
      OR EXISTS (
        SELECT 1 FROM public.mmi_billing_trial_claims AS claim
        WHERE claim.attempt_id = checkout.id
          AND claim.claimed_at <= p_now - interval '180 days'
      )
    );

  DELETE FROM public.mmi_billing_trial_claims
  WHERE claimed_at <= p_now - interval '180 days';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$function$;

CREATE FUNCTION public.purge_expired_mmi_billing_trial_claims_internal()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_deleted integer;
BEGIN
  v_deleted := public.purge_expired_mmi_billing_trial_claims(v_now);
  UPDATE public.mmi_billing_trial_claim_retention_job_health
  SET last_completed_at = v_now,
      last_deleted_count = v_deleted
  WHERE singleton;
  RETURN v_deleted;
END;
$function$;

REVOKE ALL ON FUNCTION public.mmi_claim_billing_trial(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mmi_claim_billing_trial(uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.mmi_expire_billing_checkout(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mmi_expire_billing_checkout(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.mmi_sync_billing_subscription(uuid, text, text, text, text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mmi_sync_billing_subscription(uuid, text, text, text, text, timestamptz, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.purge_expired_mmi_billing_trial_claims(timestamptz), public.purge_expired_mmi_billing_trial_claims_internal() FROM PUBLIC, anon, authenticated, service_role;

SELECT cron.schedule(
  'mmi-purge-billing-trial-claims',
  '17 3 * * *',
  'SELECT public.purge_expired_mmi_billing_trial_claims_internal();'
);

DO $postflight$
DECLARE
  v_function regprocedure;
  v_owner text;
  v_security_definer boolean;
  v_config text[];
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'public.mmi_billing_checkouts'::regclass
      AND attname = 'email_digest'
      AND NOT attnotnull
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'public.mmi_billing_checkouts'::regclass
      AND attname = 'trial_authorized_at'
      AND attnum > 0
      AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'Trial-retention checkout columns are not configured';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE oid = 'public.mmi_billing_trial_claim_retention_job_health'::regclass
      AND relrowsecurity
  ) OR NOT EXISTS (
    SELECT 1 FROM public.mmi_billing_trial_claim_retention_job_health WHERE singleton
  ) THEN
    RAISE EXCEPTION 'Trial-retention health relation is not locked down';
  END IF;
  FOREACH v_function IN ARRAY ARRAY[
    'public.mmi_claim_billing_trial(uuid,text)'::regprocedure,
    'public.mmi_expire_billing_checkout(uuid)'::regprocedure,
    'public.mmi_sync_billing_subscription(uuid,text,text,text,text,timestamp with time zone,timestamp with time zone)'::regprocedure,
    'public.purge_expired_mmi_billing_trial_claims(timestamp with time zone)'::regprocedure,
    'public.purge_expired_mmi_billing_trial_claims_internal()'::regprocedure
  ] LOOP
    SELECT pg_get_userbyid(proowner), prosecdef, proconfig
    INTO v_owner, v_security_definer, v_config
    FROM pg_proc WHERE oid = v_function;
    IF v_owner IS DISTINCT FROM 'postgres'
      OR v_security_definer IS NOT TRUE
      OR v_config IS DISTINCT FROM ARRAY['search_path=pg_catalog, public, pg_temp']::text[] THEN
      RAISE EXCEPTION 'Unexpected security settings for %', v_function;
    END IF;
  END LOOP;
  IF has_table_privilege('anon', 'public.mmi_billing_trial_claim_retention_job_health', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    OR has_table_privilege('authenticated', 'public.mmi_billing_trial_claim_retention_job_health', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    OR has_table_privilege('service_role', 'public.mmi_billing_trial_claim_retention_job_health', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    OR has_function_privilege('public', 'public.purge_expired_mmi_billing_trial_claims(timestamp with time zone)', 'EXECUTE')
    OR has_function_privilege('public', 'public.purge_expired_mmi_billing_trial_claims_internal()', 'EXECUTE') THEN
    RAISE EXCEPTION 'Trial-retention control grants are too broad';
  END IF;
  IF (SELECT count(*) FROM cron.job
      WHERE jobname = 'mmi-purge-billing-trial-claims'
        AND schedule = '17 3 * * *'
        AND command = 'SELECT public.purge_expired_mmi_billing_trial_claims_internal();'
        AND active) <> 1 THEN
    RAISE EXCEPTION 'Trial-retention cron job is not configured';
  END IF;
END;
$postflight$;

COMMIT;
