-- Billing schema recovered from staging on 2026-12-04.
-- Function bodies and execute grants were verified against production.
-- For reference and disposable database tests. Reconcile deployed schema before applying changes.

CREATE TABLE public.mmi_billing_settings (
  singleton boolean DEFAULT true NOT NULL,
  enforce_access boolean DEFAULT false NOT NULL,
  PRIMARY KEY (singleton),
  CHECK (singleton)
);
ALTER TABLE public.mmi_billing_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mmi_billing_settings FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.mmi_billing_accounts (
  user_id uuid NOT NULL,
  stripe_customer text NOT NULL,
  stripe_subscription text,
  plan text,
  status text,
  access_until timestamp with time zone,
  observed_at timestamp with time zone,
  CHECK ((((stripe_subscription IS NULL) AND (plan IS NULL) AND (status IS NULL) AND (observed_at IS NULL)) OR ((stripe_subscription IS NOT NULL) AND (plan IS NOT NULL) AND (status IS NOT NULL) AND (observed_at IS NOT NULL)))),
  PRIMARY KEY (user_id),
  CHECK ((plan = ANY (ARRAY['starter'::text, 'plus'::text, 'unlimited'::text]))),
  CHECK ((status = ANY (ARRAY['trialing'::text, 'active'::text, 'incomplete'::text, 'incomplete_expired'::text, 'past_due'::text, 'canceled'::text, 'unpaid'::text, 'paused'::text]))),
  UNIQUE (stripe_customer),
  UNIQUE (stripe_subscription),
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE
);
ALTER TABLE public.mmi_billing_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mmi_billing_accounts FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.mmi_billing_checkouts (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  user_id uuid NOT NULL,
  plan text NOT NULL,
  trial boolean NOT NULL,
  email_digest text NOT NULL,
  price text NOT NULL,
  created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  expires_at timestamp with time zone DEFAULT (date_trunc('second'::text, clock_timestamp()) + '02:00:00'::interval) NOT NULL,
  stripe_session text,
  state text DEFAULT 'open'::text NOT NULL,
  CHECK ((email_digest ~ '^[0-9a-f]{64}$'::text)),
  PRIMARY KEY (id),
  CHECK ((plan = ANY (ARRAY['starter'::text, 'plus'::text, 'unlimited'::text]))),
  CHECK ((price ~ '^price_[A-Za-z0-9]+$'::text)),
  CHECK ((state = ANY (ARRAY['open'::text, 'expired'::text, 'rejected'::text, 'complete'::text]))),
  UNIQUE (stripe_session),
  FOREIGN KEY (user_id) REFERENCES public.mmi_billing_accounts(user_id) ON DELETE CASCADE
);
CREATE INDEX mmi_billing_recent_checkouts ON public.mmi_billing_checkouts USING btree (user_id, created_at DESC);
CREATE UNIQUE INDEX mmi_billing_single_open_checkout ON public.mmi_billing_checkouts USING btree (user_id) WHERE (state = 'open'::text);
ALTER TABLE public.mmi_billing_checkouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mmi_billing_checkouts FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.mmi_billing_trial_claims (
  attempt_id uuid NOT NULL,
  user_id uuid NOT NULL,
  email_digest text NOT NULL,
  card_digest text NOT NULL,
  claimed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  CHECK ((card_digest ~ '^[0-9a-f]{64}$'::text)),
  UNIQUE (card_digest),
  CHECK ((email_digest ~ '^[0-9a-f]{64}$'::text)),
  UNIQUE (email_digest),
  PRIMARY KEY (attempt_id),
  UNIQUE (user_id)
);
ALTER TABLE public.mmi_billing_trial_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mmi_billing_trial_claims FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO public.mmi_billing_settings (singleton) VALUES (true);
GRANT SELECT, INSERT ON public.mmi_billing_accounts TO service_role;
GRANT SELECT ON public.mmi_billing_checkouts TO service_role;
GRANT UPDATE (stripe_session) ON public.mmi_billing_checkouts TO service_role;

CREATE OR REPLACE FUNCTION public.mmi_billing_plan(p_user uuid, p_now timestamp with time zone)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN NOT COALESCE((SELECT enforce_access FROM public.mmi_billing_settings WHERE singleton),false) THEN 'beta'
    WHEN EXISTS (SELECT 1 FROM public.profiles WHERE id=p_user AND is_admin IS TRUE) THEN 'unlimited'
    ELSE (SELECT plan FROM public.mmi_billing_accounts WHERE user_id=p_user
      AND status IN ('trialing','active') AND access_until>p_now)
  END
$function$;
REVOKE ALL ON FUNCTION public.mmi_billing_plan(p_user uuid, p_now timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.mmi_billing_scoring_limits(p_user uuid, p_now timestamp with time zone, p_limits mmi_public_scoring_limits)
 RETURNS mmi_public_scoring_limits
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE v_plan text:=public.mmi_billing_plan(p_user,p_now);
BEGIN
  IF v_plan='beta' THEN RETURN p_limits; END IF;
  p_limits.responses_per_account_day:=CASE v_plan
    WHEN 'starter' THEN 15 WHEN 'plus' THEN 30 WHEN 'unlimited' THEN 2147483647 ELSE 0 END;
  p_limits.attempts_per_account_day:=CASE v_plan
    WHEN 'starter' THEN 30 WHEN 'plus' THEN 60 WHEN 'unlimited' THEN 2147483647 ELSE 0 END;
  RETURN p_limits;
END;
$function$;
REVOKE ALL ON FUNCTION public.mmi_billing_scoring_limits(p_user uuid, p_now timestamp with time zone, p_limits mmi_public_scoring_limits) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.mmi_claim_billing_trial(p_attempt uuid, p_card text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
$function$;
REVOKE ALL ON FUNCTION public.mmi_claim_billing_trial(p_attempt uuid, p_card text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mmi_claim_billing_trial(p_attempt uuid, p_card text) TO service_role;

CREATE OR REPLACE FUNCTION public.mmi_expire_billing_checkout(p_attempt uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE v_user uuid;
BEGIN
  SELECT user_id INTO STRICT v_user FROM public.mmi_billing_checkouts WHERE id=p_attempt;
  PERFORM 1 FROM public.mmi_billing_accounts WHERE user_id=v_user FOR UPDATE;
  UPDATE public.mmi_billing_checkouts SET state='expired' WHERE id=p_attempt AND state='open'
    AND NOT EXISTS (SELECT 1 FROM public.mmi_billing_trial_claims WHERE attempt_id=p_attempt);
END;
$function$;
REVOKE ALL ON FUNCTION public.mmi_expire_billing_checkout(p_attempt uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mmi_expire_billing_checkout(p_attempt uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.mmi_reserve_billing_checkout(p_user uuid, p_plan text, p_trial boolean, p_email text, p_price text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
$function$;
REVOKE ALL ON FUNCTION public.mmi_reserve_billing_checkout(p_user uuid, p_plan text, p_trial boolean, p_email text, p_price text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mmi_reserve_billing_checkout(p_user uuid, p_plan text, p_trial boolean, p_email text, p_price text) TO service_role;

CREATE OR REPLACE FUNCTION public.mmi_sync_billing_subscription(p_attempt uuid, p_customer text, p_subscription text, p_plan text, p_status text, p_access_until timestamp with time zone, p_observed_at timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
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
$function$;
REVOKE ALL ON FUNCTION public.mmi_sync_billing_subscription(p_attempt uuid, p_customer text, p_subscription text, p_plan text, p_status text, p_access_until timestamp with time zone, p_observed_at timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mmi_sync_billing_subscription(p_attempt uuid, p_customer text, p_subscription text, p_plan text, p_status text, p_access_until timestamp with time zone, p_observed_at timestamp with time zone) TO service_role;
