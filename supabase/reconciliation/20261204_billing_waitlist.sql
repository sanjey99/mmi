BEGIN;

CREATE TABLE public.mmi_billing_waitlist (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL UNIQUE CHECK (char_length(email) BETWEEN 3 AND 320),
  joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  marketing_opt_in boolean NOT NULL DEFAULT false,
  marketing_opt_in_at timestamptz,
  CHECK (marketing_opt_in = (marketing_opt_in_at IS NOT NULL))
);

CREATE INDEX mmi_billing_waitlist_join_order ON public.mmi_billing_waitlist (joined_at, user_id);
ALTER TABLE public.mmi_billing_waitlist ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mmi_billing_waitlist FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.join_mmi_billing_waitlist(p_marketing_opt_in boolean DEFAULT false)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_email text;
  v_marketing_opt_in boolean := coalesce(p_marketing_opt_in, false);
BEGIN
  SELECT lower(btrim(email)) INTO v_email FROM auth.users
  WHERE id = v_user AND email_confirmed_at IS NOT NULL;
  IF v_email IS NULL OR char_length(v_email) NOT BETWEEN 3 AND 320 THEN
    RAISE EXCEPTION 'A confirmed email is required' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.mmi_billing_waitlist (user_id, email, marketing_opt_in, marketing_opt_in_at)
  VALUES (v_user, v_email, v_marketing_opt_in, CASE WHEN v_marketing_opt_in THEN clock_timestamp() END)
  ON CONFLICT (user_id) DO UPDATE SET
    email = excluded.email,
    marketing_opt_in = excluded.marketing_opt_in,
    marketing_opt_in_at = CASE
      WHEN NOT excluded.marketing_opt_in THEN NULL
      WHEN mmi_billing_waitlist.email = excluded.email
        THEN coalesce(mmi_billing_waitlist.marketing_opt_in_at, excluded.marketing_opt_in_at)
      ELSE excluded.marketing_opt_in_at
    END
  WHERE (mmi_billing_waitlist.email, mmi_billing_waitlist.marketing_opt_in)
      IS DISTINCT FROM (excluded.email, excluded.marketing_opt_in);
END;
$$;

REVOKE ALL ON FUNCTION public.join_mmi_billing_waitlist(boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.join_mmi_billing_waitlist(boolean) TO authenticated;

COMMIT;
