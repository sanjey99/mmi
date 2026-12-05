BEGIN;

DO $$ BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc
      WHERE oid = to_regprocedure('public.mmi_reserve_billing_checkout(uuid,text,boolean,text,text)'))
      IS DISTINCT FROM '785ab65458bae4e7bd9c14e8604365a1' THEN
    RAISE EXCEPTION 'Checkout seat guard differs from the reviewed deployment';
  END IF;
END $$;

ALTER TABLE public.mmi_billing_settings
ADD COLUMN waitlist_offers_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE public.mmi_billing_waitlist
ADD COLUMN offer_id uuid UNIQUE,
ADD COLUMN offer_expires_at timestamptz,
ADD COLUMN offer_sent_at timestamptz,
ADD COLUMN offer_claimed_at timestamptz,
ADD CHECK ((offer_id IS NULL) = (offer_expires_at IS NULL));

CREATE VIEW public.mmi_billing_occupied_seats AS
SELECT user_id FROM public.mmi_billing_accounts
WHERE stripe_subscription IS NOT NULL AND status NOT IN ('canceled', 'incomplete_expired')
UNION
SELECT user_id FROM public.mmi_billing_checkouts WHERE state = 'open';

CREATE VIEW public.mmi_billing_waitlist_eligible AS
SELECT w.* FROM public.mmi_billing_waitlist w
JOIN auth.users u ON u.id = w.user_id AND u.email_confirmed_at IS NOT NULL AND lower(btrim(u.email)) = w.email
WHERE NOT EXISTS (SELECT 1 FROM public.mmi_billing_occupied_seats s WHERE s.user_id = w.user_id);

REVOKE ALL ON public.mmi_billing_occupied_seats, public.mmi_billing_waitlist_eligible
FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.mmi_claim_billing_waitlist_offer()
RETURNS TABLE (offer_id uuid, email text, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
DECLARE
  v_limit integer;
  v_enabled boolean;
  v_now timestamptz;
BEGIN
  -- Use the same row lock as checkout so the two paths cannot reserve one seat.
  UPDATE public.mmi_billing_settings SET waitlist_offers_enabled = waitlist_offers_enabled
  WHERE singleton RETURNING checkout_seat_limit, waitlist_offers_enabled INTO STRICT v_limit, v_enabled;
  IF NOT v_enabled THEN RETURN; END IF;
  v_now := clock_timestamp();

  RETURN QUERY SELECT w.offer_id, w.email, w.offer_expires_at
  FROM public.mmi_billing_waitlist_eligible w
  WHERE w.offer_expires_at > v_now AND w.offer_sent_at IS NULL AND w.offer_claimed_at IS NULL
  ORDER BY w.joined_at, w.user_id LIMIT 1;
  IF FOUND THEN RETURN; END IF;

  IF (SELECT count(*) FROM public.mmi_billing_occupied_seats) +
     (SELECT count(*) FROM public.mmi_billing_waitlist_eligible w
      WHERE w.offer_expires_at > v_now AND w.offer_claimed_at IS NULL) >= v_limit THEN RETURN; END IF;

  RETURN QUERY UPDATE public.mmi_billing_waitlist w
  SET offer_id = gen_random_uuid(), offer_expires_at = v_now + interval '24 hours'
  WHERE w.user_id = (
    SELECT q.user_id FROM public.mmi_billing_waitlist_eligible q
    WHERE q.offer_id IS NULL ORDER BY q.joined_at, q.user_id LIMIT 1
  ) AND w.offer_id IS NULL
  RETURNING w.offer_id, w.email, w.offer_expires_at;
END;
$$;

CREATE FUNCTION public.mmi_mark_billing_waitlist_offer_sent(p_offer_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  UPDATE public.mmi_billing_waitlist SET offer_sent_at = clock_timestamp()
  WHERE offer_id = p_offer_id AND offer_sent_at IS NULL;
$$;

REVOKE ALL ON FUNCTION public.mmi_claim_billing_waitlist_offer(), public.mmi_mark_billing_waitlist_offer_sent(uuid)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mmi_claim_billing_waitlist_offer(), public.mmi_mark_billing_waitlist_offer_sent(uuid)
TO service_role;

CREATE OR REPLACE FUNCTION public.join_mmi_billing_waitlist(p_marketing_opt_in boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_email text;
  v_opt_in boolean := coalesce(p_marketing_opt_in, false);
  v_now timestamptz := clock_timestamp();
  v_enabled boolean;
  v_limit integer;
  v_existing public.mmi_billing_waitlist;
  v_rejoin boolean;
BEGIN
  SELECT lower(btrim(email)) INTO v_email FROM auth.users
  WHERE id = v_user AND email_confirmed_at IS NOT NULL;
  IF v_email IS NULL OR char_length(v_email) NOT BETWEEN 3 AND 320 THEN
    RAISE EXCEPTION 'A confirmed email is required' USING ERRCODE = '42501';
  END IF;

  SELECT waitlist_offers_enabled, checkout_seat_limit INTO STRICT v_enabled, v_limit
  FROM public.mmi_billing_settings WHERE singleton FOR UPDATE;
  SELECT * INTO v_existing FROM public.mmi_billing_waitlist WHERE user_id = v_user;
  v_rejoin := coalesce(v_existing.offer_expires_at <= v_now, false);

  -- A direct RPC call must not be able to put a queue ahead of available checkout.
  IF v_enabled AND (v_existing.user_id IS NULL OR v_rejoin)
     AND NOT EXISTS (SELECT 1 FROM public.mmi_billing_waitlist_eligible WHERE offer_id IS NULL)
     AND (SELECT count(*) FROM public.mmi_billing_occupied_seats) +
         (SELECT count(*) FROM public.mmi_billing_waitlist_eligible
          WHERE offer_expires_at > v_now AND offer_claimed_at IS NULL) < v_limit THEN
    RAISE EXCEPTION 'Checkout places are available' USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.mmi_billing_waitlist (user_id, email, marketing_opt_in, marketing_opt_in_at)
  VALUES (v_user, v_email, v_opt_in, CASE WHEN v_opt_in THEN v_now END)
  ON CONFLICT (user_id) DO UPDATE SET
    email = excluded.email,
    marketing_opt_in = excluded.marketing_opt_in,
    marketing_opt_in_at = CASE
      WHEN NOT excluded.marketing_opt_in THEN NULL
      WHEN mmi_billing_waitlist.email = excluded.email
        THEN coalesce(mmi_billing_waitlist.marketing_opt_in_at, excluded.marketing_opt_in_at)
      ELSE excluded.marketing_opt_in_at
    END,
    joined_at = CASE WHEN v_rejoin THEN v_now ELSE mmi_billing_waitlist.joined_at END,
    offer_id = CASE WHEN v_rejoin THEN NULL ELSE mmi_billing_waitlist.offer_id END,
    offer_expires_at = CASE WHEN v_rejoin THEN NULL ELSE mmi_billing_waitlist.offer_expires_at END,
    offer_sent_at = CASE WHEN v_rejoin THEN NULL ELSE mmi_billing_waitlist.offer_sent_at END,
    offer_claimed_at = CASE WHEN v_rejoin THEN NULL ELSE mmi_billing_waitlist.offer_claimed_at END
  WHERE v_rejoin OR (mmi_billing_waitlist.email, mmi_billing_waitlist.marketing_opt_in)
      IS DISTINCT FROM (excluded.email, excluded.marketing_opt_in);
END;
$$;

CREATE OR REPLACE FUNCTION public.mmi_reserve_billing_checkout(
  p_user uuid, p_plan text, p_trial boolean, p_email text, p_price text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  v_account public.mmi_billing_accounts;
  v_checkout public.mmi_billing_checkouts;
  v_seat_limit integer;
  v_occupied_seats bigint;
  v_offers_enabled boolean;
  v_now timestamptz;
  v_offer_id uuid;
BEGIN
  UPDATE public.mmi_billing_settings SET checkout_seat_limit = checkout_seat_limit
  WHERE singleton RETURNING checkout_seat_limit, waitlist_offers_enabled INTO STRICT v_seat_limit, v_offers_enabled;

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
  v_now := clock_timestamp();
  IF (SELECT count(*) FROM public.mmi_billing_checkouts WHERE user_id = p_user
      AND created_at > v_now - interval '1 hour') >= 5 THEN
    RETURN jsonb_build_object('result', 'try_later');
  END IF;

  SELECT count(*) INTO v_occupied_seats FROM public.mmi_billing_occupied_seats;
  IF v_occupied_seats >= v_seat_limit THEN
    RETURN jsonb_build_object('result', 'waitlist');
  END IF;

  IF v_offers_enabled THEN
    SELECT w.offer_id INTO v_offer_id FROM public.mmi_billing_waitlist_eligible w
    WHERE w.user_id = p_user AND w.offer_expires_at > v_now AND w.offer_claimed_at IS NULL;
    IF v_offer_id IS NULL AND (
      EXISTS (SELECT 1 FROM public.mmi_billing_waitlist_eligible w WHERE w.offer_id IS NULL)
      OR v_occupied_seats + (SELECT count(*) FROM public.mmi_billing_waitlist_eligible w
                            WHERE w.offer_expires_at > v_now AND w.offer_claimed_at IS NULL) >= v_seat_limit
    ) THEN
      RETURN jsonb_build_object('result', 'waitlist');
    END IF;
  END IF;

  INSERT INTO public.mmi_billing_checkouts (user_id, plan, trial, email_digest, price)
  VALUES (p_user, p_plan, p_trial, p_email, p_price) RETURNING * INTO v_checkout;

  IF v_offer_id IS NOT NULL THEN
    UPDATE public.mmi_billing_waitlist SET offer_claimed_at = v_now WHERE offer_id = v_offer_id;
  END IF;
  RETURN jsonb_build_object('result', 'new', 'checkout', to_jsonb(v_checkout));
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
