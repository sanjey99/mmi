BEGIN;

DO $$ BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc
      WHERE oid = to_regprocedure('public.mmi_billing_scoring_limits(uuid,timestamptz,public.mmi_public_scoring_limits)'))
      IS DISTINCT FROM '43ea1b25a28a5d753d6094989190581b' THEN
    RAISE EXCEPTION 'Paid scoring limit definition differs from the reviewed deployment';
  END IF;
END $$;

ALTER TABLE public.mmi_billing_settings
ADD COLUMN protect_paid_scoring boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.mmi_billing_scoring_limits(
  p_user uuid, p_now timestamptz, p_limits public.mmi_public_scoring_limits
) RETURNS public.mmi_public_scoring_limits
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  v_plan text := public.mmi_billing_plan(p_user, p_now);
  v_enabled boolean;
  v_seats integer;
  v_active bigint;
  v_remaining bigint;
  v_protected bigint;
BEGIN
  IF v_plan = 'beta' THEN RETURN p_limits; END IF;
  p_limits.responses_per_account_day := CASE v_plan
    WHEN 'starter' THEN 15 WHEN 'plus' THEN 30 WHEN 'unlimited' THEN 2147483647 ELSE 0 END;
  p_limits.attempts_per_account_day := CASE v_plan
    WHEN 'starter' THEN 30 WHEN 'plus' THEN 60 WHEN 'unlimited' THEN 2147483647 ELSE 0 END;
  IF v_plan IS DISTINCT FROM 'unlimited' THEN RETURN p_limits; END IF;

  SELECT protect_paid_scoring, checkout_seat_limit INTO v_enabled, v_seats
  FROM public.mmi_billing_settings WHERE singleton;
  IF NOT coalesce(v_enabled, false) THEN RETURN p_limits; END IF;

  -- Leave active lower plans their unused attempts, and hold a full Plus
  -- allowance for every seat that could still become a paid subscription today.
  SELECT count(*), coalesce(sum(greatest(0,
    CASE a.plan WHEN 'starter' THEN 30 WHEN 'plus' THEN 60 ELSE 0 END - coalesce(d.attempt_count, 0))), 0)
  INTO v_active, v_remaining
  FROM public.mmi_billing_accounts a
  LEFT JOIN public.mmi_public_scoring_account_days d ON d.user_id = a.user_id
    AND d.utc_day = (p_now AT TIME ZONE 'UTC')::date
  WHERE a.status IN ('trialing', 'active') AND a.access_until > p_now;

  v_protected := v_remaining + 60 * greatest(0, v_seats::bigint - v_active);
  p_limits.claims_per_day := greatest(0, p_limits.claims_per_day::bigint - v_protected)::integer;
  IF v_protected > 0 THEN
    p_limits.concurrent_claims := greatest(0, p_limits.concurrent_claims - 2);
  END IF;
  RETURN p_limits;
END;
$$;

COMMIT;
