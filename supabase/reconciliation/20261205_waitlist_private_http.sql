-- Install HTTP in a private schema so API roles cannot call it.
BEGIN;

CREATE SCHEMA IF NOT EXISTS mmi_waitlist_http;
CREATE EXTENSION IF NOT EXISTS http WITH SCHEMA mmi_waitlist_http;
REVOKE ALL ON SCHEMA mmi_waitlist_http FROM PUBLIC, anon, authenticated, service_role;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'http'
      AND extnamespace = 'mmi_waitlist_http'::regnamespace) THEN
    RAISE EXCEPTION 'The HTTP extension is already installed outside the private waitlist schema';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (VALUES ('anon'), ('authenticated'), ('service_role')) roles(role_name)
    WHERE has_schema_privilege(roles.role_name, 'mmi_waitlist_http', 'USAGE')
  ) THEN
    RAISE EXCEPTION 'An API role can access the waitlist HTTP schema';
  END IF;
END $$;

COMMIT;
