BEGIN;

CREATE TABLE public.mmi_waitlist_marketing_outbox (
  email text PRIMARY KEY,
  subscribed boolean NOT NULL,
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  pending boolean NOT NULL DEFAULT true,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_id uuid UNIQUE,
  leased_revision uuid,
  lease_expires_at timestamptz
);
CREATE INDEX mmi_waitlist_marketing_pending ON public.mmi_waitlist_marketing_outbox (next_attempt_at, email) WHERE pending;
ALTER TABLE public.mmi_waitlist_marketing_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mmi_waitlist_marketing_outbox FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.mmi_queue_waitlist_marketing_consent()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
DECLARE
  v_previous text := CASE WHEN TG_OP <> 'INSERT' AND OLD.marketing_opt_in THEN OLD.email END;
  v_current text := CASE WHEN TG_OP <> 'DELETE' AND NEW.marketing_opt_in THEN NEW.email END;
BEGIN
  IF v_previous IS DISTINCT FROM v_current THEN
    INSERT INTO public.mmi_waitlist_marketing_outbox (email, subscribed)
    SELECT email, subscribed FROM (VALUES (v_previous, false), (v_current, true)) AS changes(email, subscribed)
    WHERE email IS NOT NULL
    ON CONFLICT (email) DO UPDATE SET subscribed = excluded.subscribed,
      revision = excluded.revision, pending = true, next_attempt_at = excluded.next_attempt_at;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.mmi_queue_waitlist_marketing_consent() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER mmi_queue_waitlist_marketing_consent
AFTER INSERT OR UPDATE OF email, marketing_opt_in OR DELETE ON public.mmi_billing_waitlist
FOR EACH ROW EXECUTE FUNCTION public.mmi_queue_waitlist_marketing_consent();

INSERT INTO public.mmi_waitlist_marketing_outbox (email, subscribed)
SELECT email, true FROM public.mmi_billing_waitlist WHERE marketing_opt_in;

CREATE FUNCTION public.mmi_claim_waitlist_marketing_sync()
RETURNS TABLE (lease_id uuid, email text, subscribed boolean)
LANGUAGE sql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  UPDATE public.mmi_waitlist_marketing_outbox w
  SET lease_id = gen_random_uuid(), leased_revision = w.revision,
      lease_expires_at = clock_timestamp() + interval '1 minute'
  WHERE w.email = (
    SELECT q.email FROM public.mmi_waitlist_marketing_outbox q
    WHERE q.pending AND q.next_attempt_at <= clock_timestamp()
      AND (q.lease_id IS NULL OR q.lease_expires_at <= clock_timestamp())
    ORDER BY q.next_attempt_at, q.email FOR UPDATE SKIP LOCKED LIMIT 1
  )
  RETURNING w.lease_id, w.email, w.subscribed;
$$;

CREATE FUNCTION public.mmi_finish_waitlist_marketing_sync(p_lease_id uuid, p_success boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
DECLARE
  v_email text;
BEGIN
  UPDATE public.mmi_waitlist_marketing_outbox
  SET pending = NOT coalesce(p_success, false) OR revision <> leased_revision,
      next_attempt_at = clock_timestamp() + CASE
        WHEN NOT coalesce(p_success, false) AND revision = leased_revision THEN interval '5 minutes'
        ELSE interval '0'
      END,
      lease_id = NULL, leased_revision = NULL, lease_expires_at = NULL
  WHERE lease_id = p_lease_id RETURNING email INTO v_email;

  DELETE FROM public.mmi_waitlist_marketing_outbox
  WHERE email = v_email AND NOT subscribed AND NOT pending;
END;
$$;

REVOKE ALL ON FUNCTION public.mmi_claim_waitlist_marketing_sync(), public.mmi_finish_waitlist_marketing_sync(uuid,boolean)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mmi_claim_waitlist_marketing_sync(), public.mmi_finish_waitlist_marketing_sync(uuid,boolean)
TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
