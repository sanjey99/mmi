\set ON_ERROR_STOP on
CREATE SCHEMA vault;
CREATE SCHEMA mmi_waitlist_http;
CREATE SCHEMA cron;

CREATE TABLE vault.decrypted_secrets (name text PRIMARY KEY, decrypted_secret text NOT NULL);
CREATE TABLE cron.jobs (job_id bigint GENERATED ALWAYS AS IDENTITY, name text UNIQUE, schedule text, command text);
CREATE TYPE mmi_waitlist_http.http_header AS (field varchar, value varchar);
CREATE TYPE mmi_waitlist_http.http_request AS (
  method varchar, uri varchar, headers mmi_waitlist_http.http_header[], content_type varchar, content varchar
);
CREATE TYPE mmi_waitlist_http.http_response AS (status integer, content_type varchar, headers mmi_waitlist_http.http_header[], content varchar);
CREATE TABLE mmi_waitlist_http.requests (request mmi_waitlist_http.http_request);

CREATE FUNCTION cron.schedule(text, text, text) RETURNS bigint LANGUAGE sql AS $$
  INSERT INTO cron.jobs (name, schedule, command) VALUES ($1, $2, $3) RETURNING job_id;
$$;
CREATE FUNCTION mmi_waitlist_http.http(request mmi_waitlist_http.http_request)
RETURNS mmi_waitlist_http.http_response LANGUAGE plpgsql AS $$ BEGIN
  INSERT INTO mmi_waitlist_http.requests VALUES (request);
  RETURN ROW(200, 'application/json', NULL, '{"outcome":"no_offer"}')::mmi_waitlist_http.http_response;
END;
$$;

\ir ../../supabase/reconciliation/20261204_schedule_waitlist_dispatch.sql

DO $$ BEGIN
  BEGIN
    PERFORM public.mmi_schedule_waitlist_dispatch_request(false);
    RAISE EXCEPTION 'Dispatch ran without its Vault configuration';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  INSERT INTO vault.decrypted_secrets VALUES
    ('mmi_waitlist_supabase_url', 'https://abcdefghijklmnopqrst.supabase.co'),
    ('mmi_waitlist_dispatch_token', repeat('a', 64));
  ASSERT public.mmi_schedule_waitlist_dispatch_request(false) = 'no_offer';
  ASSERT public.mmi_schedule_waitlist_dispatch_request(true) = 'no_offer';
  ASSERT (SELECT count(*) FROM mmi_waitlist_http.requests WHERE ((request).headers[1]).value = 'Bearer ' || repeat('a', 64)) = 2;
  ASSERT (SELECT count(*) FROM mmi_waitlist_http.requests WHERE (request).uri LIKE '%/mmi-waitlist-dispatch?queue=marketing') = 1;
  ASSERT NOT EXISTS (SELECT 1 FROM cron.jobs), 'The migration scheduled an unverified job';
  ASSERT NOT has_function_privilege('authenticated', 'public.mmi_schedule_waitlist_dispatch_request(boolean)', 'EXECUTE');
  ASSERT NOT has_schema_privilege('authenticated', 'mmi_waitlist_http', 'USAGE');
END $$;
