-- Install 20261205_waitlist_private_http.sql first. Test a direct invocation
-- while offers are disabled before turning on the scheduled job.
-- Vault must contain mmi_waitlist_supabase_url and mmi_waitlist_dispatch_token.
BEGIN;

CREATE FUNCTION public.mmi_schedule_waitlist_dispatch_request(p_marketing boolean)
RETURNS text LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
DECLARE
  v_url text;
  v_token text;
  v_response mmi_waitlist_http.http_response;
  v_outcome text;
BEGIN
  SELECT decrypted_secret INTO STRICT v_url FROM vault.decrypted_secrets WHERE name = 'mmi_waitlist_supabase_url';
  SELECT decrypted_secret INTO STRICT v_token FROM vault.decrypted_secrets WHERE name = 'mmi_waitlist_dispatch_token';
  IF v_url !~ '^https://[a-z0-9]{20}\.supabase\.co$' OR v_token !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Waitlist dispatcher is not configured';
  END IF;

  v_response := mmi_waitlist_http.http(ROW(
    'POST', v_url || '/functions/v1/mmi-waitlist-dispatch' || CASE WHEN p_marketing THEN '?queue=marketing' ELSE '' END,
    ARRAY[ROW('Authorization', 'Bearer ' || v_token)::mmi_waitlist_http.http_header],
    'application/json', '{}'
  )::mmi_waitlist_http.http_request);
  IF v_response.status IS DISTINCT FROM 200 THEN
    RAISE EXCEPTION 'Waitlist dispatcher returned HTTP %', v_response.status;
  END IF;
  v_outcome := v_response.content::jsonb ->> 'outcome';
  IF v_outcome IS NULL OR v_outcome NOT IN ('sent', 'no_offer', 'synced', 'no_contact') THEN
    RAISE EXCEPTION 'Unexpected waitlist dispatcher outcome';
  END IF;
  RETURN v_outcome;
END;
$$;

REVOKE ALL ON FUNCTION public.mmi_schedule_waitlist_dispatch_request(boolean)
FROM PUBLIC, anon, authenticated, service_role;

COMMIT;

-- Schedule this after a successful direct invocation and delivery test.
-- SELECT cron.schedule('mmi-waitlist-seat-offers', '*/5 * * * *',
--   'SELECT public.mmi_schedule_waitlist_dispatch_request(false)');
--
-- Schedule this separately once the Resend marketing API key and segment are configured.
-- SELECT cron.schedule('mmi-waitlist-contacts', '2-59/5 * * * *',
--   'SELECT public.mmi_schedule_waitlist_dispatch_request(true)');
