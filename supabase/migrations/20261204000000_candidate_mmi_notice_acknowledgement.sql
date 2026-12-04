-- Candidate onboarding is an auditable acknowledgement of the precise notice
-- version the client displayed. A missing or changed active notice fails closed.
BEGIN;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS privacy_notice_version text REFERENCES public.mmi_privacy_notices(version),
  ADD COLUMN IF NOT EXISTS privacy_notice_acknowledged_at timestamptz;

ALTER TABLE public.candidate_mmi_station_sessions
  ADD COLUMN IF NOT EXISTS privacy_notice_acknowledged_at timestamptz;

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_privacy_notice_acknowledgement_pair,
  ADD CONSTRAINT profiles_privacy_notice_acknowledgement_pair CHECK (
    num_nonnulls(privacy_notice_version, privacy_notice_acknowledged_at) IN (0, 2)
  );

REVOKE UPDATE (onboarding_complete, privacy_notice_version, privacy_notice_acknowledged_at)
  ON TABLE public.profiles FROM authenticated;

-- Private-preview bootstrap. This snapshots the notice rendered by the
-- 2026-12-04.1 client bundle. It records no legal approval and refuses to
-- replace a prior snapshot under the same version.
DO $bootstrap$
DECLARE
  v_version constant text := '2026-12-04.1';
  v_processor_name constant text := 'Cloudflare, Supabase, Stripe when offered, Resend, Google Gmail, and the configured AI provider';
  v_notice_text constant text := $notice$
Privacy notice
PRIVACY / 2026-12-04.1
4 December 2026
Draft updated for UK pre-university applicants, including students under 18, and public registration. The support/privacy contact is interviewstation.admin@gmail.com. Controller identity, legal bases, international-transfer safeguards, provider retention schedules, and children's data protection assessment still require qualified review.

Your privacy at a glance
Interview Station is for university applicants, including students under 18. We use the same private account settings for everyone and do not ask for your date of birth. Other candidates cannot see your answers or progress. We do not use advertising trackers, sell your data, or publish a public candidate profile.
We need your email to protect your account. You can practise with made-up examples and type instead of using the microphone. Your submitted answer goes to an AI provider for feedback. We keep your scores, explanations, and short answer excerpts; the full transcript is deleted after scoring or within 24 hours if scoring is unresolved. Never include real patient information or anything sensitive.
AI feedback can be wrong and does not decide your university admission. If you are unsure about sharing something, leave it out and ask a parent, teacher, or trusted adult. You can ask the founding team for help with your information or to close your account.
Who operates this preview
The Interview Station founding team operates this interview-practice beta and decides how beta data is used. Accounts may be invited or created through public registration when it is available. The legal operating person or company has not yet been finalized in this draft. Contact interviewstation.admin@gmail.com for support, privacy questions, or requests about your information.
This draft notice describes the current preview data flows. The operator identity and external-test scope require confirmation and qualified review before outside testing; preparing the notice does not complete that review.
Information we collect
We collect only information used to operate, secure, and evaluate the preview.
Account and profile data: email address, an optional profile name, target university, entry year, onboarding status, role, and account timestamps. Registration does not request your date of birth or a real name.
Practice data: selected question and category, session timing and status, AI-generated rubric scores, per-criterion justifications, supporting answer excerpts of up to 300 characters per criterion, and progress summaries. Our application and database never store raw MMI audio; we delete the full MMI transcript immediately after successful scoring and within 24 hours when unresolved. Supporting excerpts remain with your feedback.
Content operations: questions, guidance notes, tags, draft or published status, and configuration actions submitted by authorized administrators.
Tester reports: category, severity, screen, message, app version, reply permission, and account ID. The review API hides the account ID when reply permission is off.
Technical records: security, authentication, delivery, and error metadata processed by our hosting and backend providers. The app does not intentionally attach screenshots, browser logs, access tokens, answers, or transcripts to tester reports.
Runtime monitoring: for signed-in accounts, we count unexpected app errors using the account ID, hour, fixed error category, and broad screen area. These counters do not contain error messages, stack traces, URLs, query strings, invitation links, answers, or recordings. Administrators see aggregate counts. Independent GitHub health checks receive service health states only, without candidate data.
Feedback allowances: private records count each account’s daily feedback use and keep response IDs with the time each answer first entered scoring. No answer text is added to these records. The allowance screen receives only your own remaining counts, reset time, and availability; it cannot request another account’s counts.
How and why we use information
We use account and practice information to provide interview practice, authenticate users, restore sessions, produce feedback, show progress, operate the question desk, prevent abuse, diagnose failures, and improve the product.
The provisional legal bases are providing the requested service where applicable and the founding team’s legitimate interests in operating, securing, and evaluating the product. These bases and how they apply to younger users require qualified review. Reading this notice is not consent to optional marketing or tracking. Reply permission controls whether an administrator receives your account ID with a tester report.
AI scores are formative and do not produce legal or similarly significant decisions about you. They are not used to decide medical treatment, employment, education admission, credit, or access to a public service.
Service providers and AI processing
Cloudflare serves the main web application. Supabase provides authentication, database, and Edge Function services. When scoring is enabled, the server sends the selected prompt and submitted answer to the AI provider configured by the founding team. Browser speech and AI providers may process data under their own terms and retention practices. Authorized founders may review product feedback and support records.
If paid plans or trials are offered, Stripe handles checkout and subscription payments. The billing service links your account to Stripe customer, checkout and subscription identifiers, plan, status and access dates. Trial checks store coded identifiers derived from email and card information to prevent repeat claims. Contact support about billing records when you request an export or close an account.
Resend delivers account invitations, confirmation messages, and password-reset emails for the main application. Resend processes the recipient email address, message content, account-action link, and delivery metadata. If you email our Gmail support address, Google and the team members with access to the mailbox handle your message and any information you include. Do not send passwords, sign-in links, or real patient details to support.
The main app and administrator-only GPT-5.5 comparison app use the same Supabase project, accounts, and practice-history data. Tester accounts do not gain administrator privileges or access to another account’s private practice records. The configured scoring provider and its handling settings must be confirmed for the external test.
These providers may process data in countries outside your own. Contractual safeguards, project regions, provider settings, and current subprocessor lists must be confirmed before a wider round. We do not sell preview personal data or use it for advertising.
Browser storage and security
On the web, the authentication session is stored in browser session storage so it can survive a refresh in the same tab and is not intentionally kept as a long-lived local-storage login. Explicit sign-out removes the session.
We use authorization checks, row-level security, fixed server response shapes, rate limits, and server-owned scoring controls. No internet service is risk-free; report suspected unauthorized access to interviewstation.admin@gmail.com and avoid entering real patient data.
Retention and your choices
The runtime-error counters are retained for seven full UTC days plus the current day, up to eight days while the daily cleanup is healthy. Aggregate activity and cost views use existing account and practice records; we do not add advertising trackers or session replay.
Daily feedback-use records and first-admission response IDs and timestamps are kept for seven full UTC days plus the current day, up to eight days while the daily cleanup is healthy. They enforce fair-use limits and protect the shared service from excess spending. They do not add answer text or make your records public.
If you contact support, the founding team aims to delete its Gmail copy within 30 days after closing the request. Resend delivery logs and provider backups have separate retention schedules that the team must verify before public registration. Expiry of an account-action link does not remove delivered mail from your inbox.
Structured practice outcomes, bounded supporting answer excerpts, and scoring justifications form your practice history and are kept for the lifetime of your account. When you ask us to close your account, we verify the request and delete this history with your account. Our application and database delete the full MMI transcript immediately after successful scoring and within 24 hours when unresolved; raw MMI audio is never stored by us. Supporting excerpts remain with your feedback and may include a complete short answer. External speech and AI providers may retain or process data under their own terms.
Ask the founding team to access, correct, export, restrict, object to use of, or delete information associated with your account. The available rights depend on the applicable law and legal basis. You may also raise a concern with the relevant data-protection authority; UK participants can contact the Information Commissioner’s Office.
Scope and changes
This beta is being prepared for UK pre-university applicants, including students under 18, with public registration as well as invitations. We use the same privacy defaults across accounts and do not collect age information. A children’s data protection impact assessment and review of the operator, contact, providers, legal bases, and retention decisions remain launch tasks. We will explain material changes in the app or through the working contact channel.
$notice$;
  v_existing public.mmi_privacy_notices%ROWTYPE;
BEGIN
  SELECT * INTO v_existing
  FROM public.mmi_privacy_notices
  WHERE version = v_version
  FOR KEY SHARE;
  IF FOUND AND (
    v_existing.processor_name IS DISTINCT FROM v_processor_name
    OR v_existing.notice_text IS DISTINCT FROM v_notice_text
    OR v_existing.retention_mode IS DISTINCT FROM 'fixed_days'::public.mmi_transcript_retention_mode
    OR v_existing.retention_days IS DISTINCT FROM 1
    OR v_existing.published_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Existing privacy notice % does not match the 2026-12-04.1 client snapshot', v_version;
  END IF;

  IF v_existing.version IS NOT NULL AND NOT v_existing.is_active THEN
    RAISE EXCEPTION 'Cannot reactivate a superseded privacy notice';
  END IF;
  UPDATE public.mmi_privacy_notices
  SET is_active = FALSE, updated_at = clock_timestamp()
  WHERE is_active AND version <> v_version;

  INSERT INTO public.mmi_privacy_notices (
    version, processor_name, notice_text, retention_mode, retention_days, published_at, is_active
  ) VALUES (
    v_version, v_processor_name, v_notice_text, 'fixed_days', 1, clock_timestamp(), TRUE
  ) ON CONFLICT (version) DO UPDATE
  SET is_active = TRUE, updated_at = clock_timestamp();
END;
$bootstrap$;

CREATE OR REPLACE FUNCTION public.get_candidate_onboarding_notice_status(
  p_privacy_notice_version text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_notice_version text;
  v_onboarding_complete boolean;
  v_acknowledged_version text;
BEGIN
  IF v_user_id IS NULL OR auth.role() IS DISTINCT FROM 'authenticated' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'authentication required';
  END IF;
  IF p_privacy_notice_version IS NULL OR btrim(p_privacy_notice_version) = '' OR char_length(p_privacy_notice_version) > 80 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_candidate_privacy_notice_version';
  END IF;

  SELECT notice.version INTO v_notice_version
  FROM public.mmi_privacy_notices AS notice
  WHERE notice.version = p_privacy_notice_version
    AND notice.is_active
    AND notice.published_at IS NOT NULL
  FOR SHARE;

  IF v_notice_version IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.mmi_privacy_notices AS notice
      WHERE notice.is_active AND notice.published_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'candidate_privacy_notice_version_not_current';
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'candidate_privacy_notice_unavailable';
  END IF;

  SELECT profile.onboarding_complete, profile.privacy_notice_version
  INTO v_onboarding_complete, v_acknowledged_version
  FROM public.profiles AS profile
  WHERE profile.id = v_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'profile required';
  END IF;

  RETURN jsonb_build_object(
    'acknowledgementRequired', NOT COALESCE(v_onboarding_complete, FALSE)
      OR v_acknowledged_version IS DISTINCT FROM v_notice_version,
    'noticeVersion', v_notice_version
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.complete_candidate_onboarding(
  p_university_target text,
  p_entry_year integer,
  p_privacy_notice_version text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_notice_version text;
  v_target text := lower(btrim(p_university_target));
BEGIN
  IF v_user_id IS NULL OR auth.role() IS DISTINCT FROM 'authenticated' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'authentication required';
  END IF;
  IF v_target IS NULL OR v_target <> ALL (ARRAY['oxford', 'cambridge', 'ucl', 'imperial', 'king''s', 'edinburgh', 'manchester', 'bristol', 'leeds', 'other'])
    OR p_entry_year IS NULL OR p_entry_year NOT BETWEEN 2026 AND 2028
    OR p_privacy_notice_version IS NULL OR btrim(p_privacy_notice_version) = '' OR char_length(p_privacy_notice_version) > 80 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_candidate_onboarding_request';
  END IF;

  SELECT notice.version INTO v_notice_version
  FROM public.mmi_privacy_notices AS notice
  WHERE notice.version = p_privacy_notice_version
    AND notice.is_active
    AND notice.published_at IS NOT NULL
  FOR SHARE;
  IF v_notice_version IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.mmi_privacy_notices AS notice
      WHERE notice.is_active AND notice.published_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'candidate_privacy_notice_version_not_current';
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'candidate_privacy_notice_unavailable';
  END IF;

  UPDATE public.profiles AS profile
  SET university_target = v_target,
      entry_year = p_entry_year,
      onboarding_complete = TRUE,
      privacy_notice_version = v_notice_version,
      privacy_notice_acknowledged_at = CASE WHEN profile.privacy_notice_version = v_notice_version
        THEN profile.privacy_notice_acknowledged_at ELSE clock_timestamp() END,
      updated_at = clock_timestamp()
  WHERE profile.id = v_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'profile required';
  END IF;

  RETURN jsonb_build_object('acknowledged', TRUE);
END;
$function$;

ALTER FUNCTION public.get_candidate_onboarding_notice_status(text) OWNER TO postgres;
ALTER FUNCTION public.complete_candidate_onboarding(text, integer, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_candidate_onboarding_notice_status(text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.complete_candidate_onboarding(text, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_candidate_onboarding_notice_status(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_candidate_onboarding(text, integer, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.enforce_candidate_mmi_station_notice_acknowledgement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_onboarding_complete boolean;
  v_acknowledged_notice_version text;
  v_active_notice_version text;
  v_acknowledged_at timestamptz;
BEGIN
  -- Trusted maintenance callers retain their existing insertion semantics. Every
  -- candidate admission reaches this trigger through an authenticated RPC.
  IF auth.role() IS DISTINCT FROM 'authenticated' THEN RETURN NEW; END IF;
  IF v_user_id IS NULL OR NEW.user_id IS DISTINCT FROM v_user_id THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'candidate session owner required';
  END IF;
  SELECT profile.onboarding_complete, profile.privacy_notice_version, profile.privacy_notice_acknowledged_at
  INTO v_onboarding_complete, v_acknowledged_notice_version, v_acknowledged_at
  FROM public.profiles AS profile WHERE profile.id = v_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'profile required'; END IF;
  SELECT notice.version INTO v_active_notice_version
  FROM public.mmi_privacy_notices AS notice
  WHERE notice.is_active AND notice.published_at IS NOT NULL
  LIMIT 1 FOR SHARE;
  IF v_active_notice_version IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'candidate_privacy_notice_unavailable';
  END IF;
  IF NOT COALESCE(v_onboarding_complete, FALSE)
    OR v_acknowledged_notice_version IS DISTINCT FROM v_active_notice_version THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'candidate_privacy_notice_reacknowledgement_required';
  END IF;
  NEW.privacy_notice_version := v_active_notice_version;
  NEW.privacy_notice_acknowledged_at := v_acknowledged_at;
  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.enforce_candidate_mmi_station_notice_acknowledgement() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enforce_candidate_mmi_station_notice_acknowledgement()
  FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS candidate_mmi_station_notice_acknowledgement ON public.candidate_mmi_station_sessions;
CREATE TRIGGER candidate_mmi_station_notice_acknowledgement
BEFORE INSERT ON public.candidate_mmi_station_sessions
FOR EACH ROW EXECUTE FUNCTION public.enforce_candidate_mmi_station_notice_acknowledgement();

DO $postflight$
BEGIN
  IF has_column_privilege('authenticated', 'public.profiles', 'onboarding_complete', 'UPDATE')
    OR has_column_privilege('authenticated', 'public.profiles', 'privacy_notice_version', 'UPDATE')
    OR has_column_privilege('authenticated', 'public.profiles', 'privacy_notice_acknowledged_at', 'UPDATE')
    OR has_function_privilege('public', 'public.get_candidate_onboarding_notice_status(text)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.get_candidate_onboarding_notice_status(text)', 'EXECUTE')
    OR has_function_privilege('service_role', 'public.get_candidate_onboarding_notice_status(text)', 'EXECUTE')
    OR NOT has_function_privilege('authenticated', 'public.get_candidate_onboarding_notice_status(text)', 'EXECUTE')
    OR has_function_privilege('public', 'public.complete_candidate_onboarding(text,integer,text)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.complete_candidate_onboarding(text,integer,text)', 'EXECUTE')
    OR has_function_privilege('service_role', 'public.complete_candidate_onboarding(text,integer,text)', 'EXECUTE')
    OR NOT has_function_privilege('authenticated', 'public.complete_candidate_onboarding(text,integer,text)', 'EXECUTE')
    OR has_function_privilege('public', 'public.enforce_candidate_mmi_station_notice_acknowledgement()', 'EXECUTE')
    OR has_function_privilege('anon', 'public.enforce_candidate_mmi_station_notice_acknowledgement()', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.enforce_candidate_mmi_station_notice_acknowledgement()', 'EXECUTE')
    OR has_function_privilege('service_role', 'public.enforce_candidate_mmi_station_notice_acknowledgement()', 'EXECUTE')
    OR NOT EXISTS (
      SELECT 1 FROM pg_trigger
      WHERE tgrelid = 'public.candidate_mmi_station_sessions'::regclass
        AND tgname = 'candidate_mmi_station_notice_acknowledgement'
        AND tgfoid = 'public.enforce_candidate_mmi_station_notice_acknowledgement()'::regprocedure
        AND tgenabled = 'O' AND NOT tgisinternal
    ) THEN
    RAISE EXCEPTION 'Candidate onboarding acknowledgement privilege boundary failed';
  END IF;
END;
$postflight$;

COMMIT;
