-- Apply after reconciling the deployed billing schema. The plans UI needs to
-- handle the 'waitlist' outcome before this is enabled for public checkout.
BEGIN;

DO $$ BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc
      WHERE oid = to_regprocedure('public.mmi_reserve_billing_checkout(uuid,text,boolean,text,text)'))
      IS DISTINCT FROM 'b06e6c6ab5a6d83e2c2c94df46b77700' THEN
    RAISE EXCEPTION 'Billing checkout definition differs from the reviewed deployment';
  END IF;
END $$;

ALTER TABLE public.mmi_billing_settings
ADD COLUMN checkout_seat_limit integer NOT NULL DEFAULT 50 CHECK (checkout_seat_limit >= 0);

CREATE OR REPLACE FUNCTION public.mmi_reserve_billing_checkout(
  p_user uuid, p_plan text, p_trial boolean, p_email text, p_price text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  v_account public.mmi_billing_accounts;
  v_checkout public.mmi_billing_checkouts;
  v_seat_limit integer;
  v_occupied_seats bigint;
BEGIN
  -- An update serializes reservations across accounts. At stronger transaction
  -- isolation concurrent callers get a serialization error instead of stale counts.
  UPDATE public.mmi_billing_settings SET checkout_seat_limit = checkout_seat_limit
  WHERE singleton RETURNING checkout_seat_limit INTO STRICT v_seat_limit;

  SELECT * INTO STRICT v_account FROM public.mmi_billing_accounts WHERE user_id = p_user FOR UPDATE;
  IF v_account.stripe_subscription IS NOT NULL AND v_account.status NOT IN ('canceled', 'incomplete_expired') THEN
    RETURN jsonb_build_object('result', 'manage_subscription');
  END IF;

  SELECT * INTO v_checkout FROM public.mmi_billing_checkouts WHERE user_id = p_user AND state = 'open';
  IF FOUND THEN
    RETURN jsonb_build_object('result', 'existing', 'checkout', to_jsonb(v_checkout));
  END IF;

  IF p_trial AND EXISTS (SELECT 1 FROM public.mmi_billing_trial_claims WHERE user_id = p_user OR email_digest = p_email) THEN
    RETURN jsonb_build_object('result', 'trial_used');
  END IF;
  IF (SELECT count(*) FROM public.mmi_billing_checkouts WHERE user_id = p_user
      AND created_at > clock_timestamp() - interval '1 hour') >= 5 THEN
    RETURN jsonb_build_object('result', 'try_later');
  END IF;

  -- Keep recoverable Stripe subscriptions and all open checkouts reserved.
  -- A checkout can complete just before expiry while its webhook is in transit.
  SELECT count(*) INTO v_occupied_seats FROM (
    SELECT user_id FROM public.mmi_billing_accounts
    WHERE stripe_subscription IS NOT NULL AND status NOT IN ('canceled', 'incomplete_expired')
    UNION
    SELECT user_id FROM public.mmi_billing_checkouts WHERE state = 'open'
  ) occupied;
  IF v_occupied_seats >= v_seat_limit THEN
    RETURN jsonb_build_object('result', 'waitlist');
  END IF;

  INSERT INTO public.mmi_billing_checkouts (user_id, plan, trial, email_digest, price)
  VALUES (p_user, p_plan, p_trial, p_email, p_price) RETURNING * INTO v_checkout;
  RETURN jsonb_build_object('result', 'new', 'checkout', to_jsonb(v_checkout));
END;
$$;

COMMIT;
