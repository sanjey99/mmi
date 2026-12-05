-- Apply before deploying billing functions. Enforcement is a separate release switch.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';

CREATE TABLE public.mmi_billing_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enforce_access boolean NOT NULL DEFAULT false
);
INSERT INTO public.mmi_billing_settings DEFAULT VALUES;

CREATE TABLE public.mmi_billing_accounts (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  stripe_customer text NOT NULL UNIQUE,
  stripe_subscription text UNIQUE,
  plan text CHECK (plan IN ('starter','plus','unlimited')),
  status text CHECK (status IN ('trialing','active','incomplete','incomplete_expired','past_due','canceled','unpaid','paused')),
  access_until timestamptz,
  observed_at timestamptz,
  CHECK ((stripe_subscription IS NULL AND plan IS NULL AND status IS NULL AND observed_at IS NULL)
    OR (stripe_subscription IS NOT NULL AND plan IS NOT NULL AND status IS NOT NULL AND observed_at IS NOT NULL))
);

CREATE TABLE public.mmi_billing_checkouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.mmi_billing_accounts(user_id) ON DELETE CASCADE,
  plan text NOT NULL CHECK (plan IN ('starter','plus','unlimited')),
  trial boolean NOT NULL,
  email_digest text NOT NULL CHECK (email_digest ~ '^[0-9a-f]{64}$'),
  price text NOT NULL CHECK (price ~ '^price_[A-Za-z0-9]+$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Stripe permits custom expiries between 30 minutes and 24 hours.
  expires_at timestamptz NOT NULL DEFAULT (date_trunc('second',clock_timestamp())+interval '2 hours'),
  stripe_session text UNIQUE,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','expired','rejected','complete'))
);
CREATE UNIQUE INDEX mmi_billing_single_open_checkout ON public.mmi_billing_checkouts(user_id) WHERE state='open';
CREATE INDEX mmi_billing_recent_checkouts ON public.mmi_billing_checkouts(user_id,created_at DESC);

-- Deliberately independent of account deletion. No card number, raw email or IP.
CREATE TABLE public.mmi_billing_trial_claims (
  attempt_id uuid PRIMARY KEY,
  user_id uuid NOT NULL UNIQUE,
  email_digest text NOT NULL UNIQUE CHECK (email_digest ~ '^[0-9a-f]{64}$'),
  card_digest text NOT NULL UNIQUE CHECK (card_digest ~ '^[0-9a-f]{64}$'),
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.mmi_billing_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mmi_billing_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mmi_billing_checkouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mmi_billing_trial_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mmi_billing_settings,public.mmi_billing_accounts,public.mmi_billing_checkouts,public.mmi_billing_trial_claims
  FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.mmi_billing_accounts TO service_role;
GRANT SELECT ON public.mmi_billing_checkouts TO service_role;
GRANT UPDATE (stripe_session) ON public.mmi_billing_checkouts TO service_role;

CREATE FUNCTION public.mmi_reserve_billing_checkout(p_user uuid,p_plan text,p_trial boolean,p_email text,p_price text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $fn$
DECLARE
  v_account public.mmi_billing_accounts;
  v_checkout public.mmi_billing_checkouts;
BEGIN
  SELECT * INTO STRICT v_account FROM public.mmi_billing_accounts WHERE user_id=p_user FOR UPDATE;
  IF v_account.stripe_subscription IS NOT NULL AND v_account.status NOT IN ('canceled','incomplete_expired') THEN
    RETURN jsonb_build_object('result','manage_subscription');
  END IF;
  SELECT * INTO v_checkout FROM public.mmi_billing_checkouts WHERE user_id=p_user AND state='open';
  IF FOUND THEN
    RETURN jsonb_build_object('result','existing','checkout',to_jsonb(v_checkout));
  END IF;
  IF p_trial AND EXISTS (SELECT 1 FROM public.mmi_billing_trial_claims WHERE user_id=p_user OR email_digest=p_email) THEN
    RETURN jsonb_build_object('result','trial_used');
  END IF;
  IF (SELECT count(*) FROM public.mmi_billing_checkouts WHERE user_id=p_user AND created_at>clock_timestamp()-interval '1 hour')>=5 THEN
    RETURN jsonb_build_object('result','try_later');
  END IF;
  INSERT INTO public.mmi_billing_checkouts(user_id,plan,trial,email_digest,price)
    VALUES(p_user,p_plan,p_trial,p_email,p_price) RETURNING * INTO v_checkout;
  RETURN jsonb_build_object('result','new','checkout',to_jsonb(v_checkout));
END;
$fn$;

CREATE FUNCTION public.mmi_claim_billing_trial(p_attempt uuid,p_card text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $fn$
DECLARE
  v_checkout public.mmi_billing_checkouts;
BEGIN
  SELECT * INTO STRICT v_checkout FROM public.mmi_billing_checkouts WHERE id=p_attempt;
  PERFORM 1 FROM public.mmi_billing_accounts WHERE user_id=v_checkout.user_id FOR UPDATE;
  SELECT * INTO STRICT v_checkout FROM public.mmi_billing_checkouts WHERE id=p_attempt FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.mmi_billing_trial_claims WHERE attempt_id=p_attempt AND card_digest=p_card) THEN
    RETURN true;
  END IF;
  IF NOT v_checkout.trial OR v_checkout.state<>'open' THEN RETURN false; END IF;
  INSERT INTO public.mmi_billing_trial_claims(attempt_id,user_id,email_digest,card_digest)
    VALUES(v_checkout.id,v_checkout.user_id,v_checkout.email_digest,p_card)
    ON CONFLICT DO NOTHING;
  IF FOUND THEN RETURN true; END IF;
  UPDATE public.mmi_billing_checkouts SET state='rejected' WHERE id=p_attempt;
  RETURN false;
END;
$fn$;

CREATE FUNCTION public.mmi_expire_billing_checkout(p_attempt uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $fn$
DECLARE v_user uuid;
BEGIN
  SELECT user_id INTO STRICT v_user FROM public.mmi_billing_checkouts WHERE id=p_attempt;
  PERFORM 1 FROM public.mmi_billing_accounts WHERE user_id=v_user FOR UPDATE;
  UPDATE public.mmi_billing_checkouts SET state='expired' WHERE id=p_attempt AND state='open'
    AND NOT EXISTS (SELECT 1 FROM public.mmi_billing_trial_claims WHERE attempt_id=p_attempt);
END;
$fn$;

CREATE FUNCTION public.mmi_sync_billing_subscription(p_attempt uuid,p_customer text,p_subscription text,
  p_plan text,p_status text,p_access_until timestamptz,p_observed_at timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $fn$
DECLARE
  v_checkout public.mmi_billing_checkouts;
  v_account public.mmi_billing_accounts;
BEGIN
  SELECT * INTO STRICT v_checkout FROM public.mmi_billing_checkouts WHERE id=p_attempt;
  SELECT * INTO STRICT v_account FROM public.mmi_billing_accounts WHERE user_id=v_checkout.user_id FOR UPDATE;
  SELECT * INTO STRICT v_checkout FROM public.mmi_billing_checkouts WHERE id=p_attempt FOR UPDATE;
  IF v_account.stripe_customer IS DISTINCT FROM p_customer THEN RAISE EXCEPTION 'billing customer mismatch'; END IF;
  IF v_checkout.trial AND NOT EXISTS (SELECT 1 FROM public.mmi_billing_trial_claims WHERE attempt_id=p_attempt) THEN
    RAISE EXCEPTION 'trial was not authorized';
  END IF;
  IF v_account.stripe_subscription IS DISTINCT FROM p_subscription THEN
    -- A late event for a prior checkout cannot replace the current subscription.
    IF v_checkout.state<>'open' OR
      (v_account.stripe_subscription IS NOT NULL AND v_account.status NOT IN ('canceled','incomplete_expired')) THEN
      RETURN;
    END IF;
  ELSIF v_account.observed_at>p_observed_at THEN RETURN;
  END IF;
  UPDATE public.mmi_billing_accounts SET stripe_subscription=p_subscription,plan=p_plan,status=p_status,
    access_until=p_access_until,observed_at=p_observed_at WHERE user_id=v_account.user_id;
  UPDATE public.mmi_billing_checkouts SET state='complete' WHERE id=p_attempt AND state='open';
END;
$fn$;

CREATE FUNCTION public.mmi_billing_plan(p_user uuid,p_now timestamptz)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $fn$
  SELECT CASE
    WHEN NOT COALESCE((SELECT enforce_access FROM public.mmi_billing_settings WHERE singleton),false) THEN 'beta'
    WHEN EXISTS (SELECT 1 FROM public.profiles WHERE id=p_user AND is_admin IS TRUE) THEN 'unlimited'
    ELSE (SELECT plan FROM public.mmi_billing_accounts WHERE user_id=p_user
      AND status IN ('trialing','active') AND access_until>p_now)
  END
$fn$;

REVOKE ALL ON FUNCTION public.mmi_reserve_billing_checkout(uuid,text,boolean,text,text),
  public.mmi_claim_billing_trial(uuid,text),public.mmi_expire_billing_checkout(uuid),
  public.mmi_sync_billing_subscription(uuid,text,text,text,text,timestamptz,timestamptz),
  public.mmi_billing_plan(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.mmi_reserve_billing_checkout(uuid,text,boolean,text,text),
  public.mmi_claim_billing_trial(uuid,text),public.mmi_expire_billing_checkout(uuid),
  public.mmi_sync_billing_subscription(uuid,text,text,text,text,timestamptz,timestamptz) TO service_role;