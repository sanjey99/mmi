-- Publish a new snapshot. Existing acknowledgements keep the text they covered.
BEGIN;

LOCK TABLE public.mmi_privacy_notices IN SHARE ROW EXCLUSIVE MODE;

DO $publish$
DECLARE
  v_version constant text := '2026-12-12.1';
  v_processors constant text := 'Cloudflare, Supabase, OpenAI, Stripe, Resend, and Google Gmail';
  v_text constant text := $notice$
Privacy notice
PRIVACY / 2026-12-12.1
12 December 2026
Updated to explain trial records, the subscription seller and email retention. You can reach the founding team at interviewstation.admin@gmail.com about your information.
Your privacy at a glance
Interview Station is for university applicants, including students under 18. We use the same private account settings for everyone and do not ask for your date of birth. Other candidates cannot see your answers or progress. We do not use advertising trackers, sell your data, or publish a public candidate profile.
We need your email to protect your account. You can practise with made-up examples and type instead of using the microphone. Your submitted answer goes to an AI provider for feedback. We keep your scores, explanations, and short answer excerpts; the full transcript is deleted after scoring or within 24 hours if scoring is unresolved. Never include real patient information or anything sensitive.
AI feedback can be wrong and does not decide your university admission. If you are unsure about sharing something, leave it out and ask a parent, teacher, or trusted adult. You can ask the founding team for help with your information or to close your account.
Who runs Interview Station
The Interview Station founding team runs the service and decides how practice data is used. Dharun Thambiayah sells Interview Station subscriptions. The seller’s business address is 221 Exeter Road, HA2 9PF, United Kingdom. Email interviewstation.admin@gmail.com for help, to request a copy of your data, or to close your account.
The team has yet to confirm the legal identity of the data controller for the service.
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
Cloudflare serves the website. Its Turnstile security check helps protect account registration, sign-in, and password recovery. Supabase manages accounts and runs our database and server functions. The primary production database is hosted in Singapore.
Stripe handles subscription checkout and payments, including the three-day trial. Our billing service records your Stripe customer, checkout and subscription identifiers, your plan, its status and when access ends. To check for repeat trials, we use coded versions of your email address and the card fingerprint supplied by Stripe. Our trial-claim record also contains your account ID, the checkout attempt ID and when you claimed the trial.
Resend sends account invitations, confirmations, password resets and waitlist offers. It processes your email address, message content, any account-action link and delivery information. If you also opt in to Interview Station news, we add your address to the mailing list. You can withdraw that choice. If you email our Gmail support address, Google and the team members with access to the mailbox handle your message and any information you include. Do not send passwords, sign-in links, or real patient details to support.
For AI feedback, our server sends the interview prompt, marking criteria, and your submitted answer to OpenAI. If you use browser speech recognition, your browser or its speech provider may also process your voice. You can type your answer instead. The administrator-only model comparison uses the same Supabase project and practice history as the main app.
Providers may process information in countries outside your own. The database location applies to our primary database. Other services, including AI scoring and email delivery, may process information elsewhere. You can contact the founding team about transfers and safeguards.
Browser storage and security
On the web, the authentication session is stored in browser session storage so it can survive a refresh in the same tab and is not intentionally kept as a long-lived local-storage login. Explicit sign-out removes the session.
We use authorization checks, row-level security, fixed server response shapes, rate limits, and server-owned scoring controls. No internet service is risk-free; report suspected unauthorized access to interviewstation.admin@gmail.com and avoid entering real patient data.
Retention and your choices
The runtime-error counters are retained for seven full UTC days plus the current day, up to eight days while the daily cleanup is healthy. Aggregate activity and cost views use existing account and practice records; we do not add advertising trackers or session replay.
Daily feedback-use records and first-admission response IDs and timestamps are kept for seven full UTC days plus the current day, up to eight days while the daily cleanup is healthy. They enforce fair-use limits and protect the shared service from excess spending. They do not add answer text or make your records public.
We keep the coded email and card identifiers used to prevent repeat trials for 180 days from the date you claim the trial. This period also applies if you close your account or continue as a paid subscriber. The identifiers become eligible for deletion at that point and are removed in the next daily cleanup. If you start checkout without claiming a trial, any remaining coded email on that checkout becomes eligible for deletion 180 days after checkout started. Stripe payment and invoice records are handled separately.
When you contact support, we aim to remove our Gmail copy within 30 days of closing the request. Gmail keeps messages moved to Trash for up to another 30 days unless they are permanently deleted sooner. On our current Resend Free plan, Resend retains sent emails and delivery logs for 30 days and says its backups persist for seven days. Your copy of an email stays in your mailbox until you or your email provider remove it.
Structured practice outcomes, bounded supporting answer excerpts, and scoring justifications form your practice history and are kept for the lifetime of your account. When you ask us to close your account, we verify the request and delete this history with your account. Our application and database delete the full MMI transcript immediately after successful scoring and within 24 hours when unresolved; raw MMI audio is never stored by us. Supporting excerpts remain with your feedback and may include a complete short answer. External speech and AI providers may retain or process data under their own terms.
Ask the founding team to access, correct, export, restrict, object to use of, or delete information associated with your account. The available rights depend on the applicable law and legal basis. You may also raise a concern with the relevant data-protection authority; UK participants can contact the Information Commissioner’s Office.
Scope and changes
This service is open to UK pre-university applicants, including students under 18, through public registration and invitations. We use the same privacy defaults across accounts and do not collect age information. A children’s data protection impact assessment and review of the operator, contact, providers, legal bases, and retention decisions are outstanding. We will explain material changes in the app or through the working contact channel.
$notice$;
  v_active public.mmi_privacy_notices%ROWTYPE;
BEGIN
  SELECT * INTO STRICT v_active FROM public.mmi_privacy_notices WHERE is_active;
  IF v_active.version = v_version THEN
    IF v_active.notice_text IS DISTINCT FROM v_text OR v_active.processor_name IS DISTINCT FROM v_processors
        OR v_active.published_at IS NULL THEN
      RAISE EXCEPTION 'Published notice differs from the release snapshot';
    END IF;
    RETURN;
  END IF;
  IF v_active.version <> '2026-12-05.1' OR v_active.published_at IS NULL THEN
    RAISE EXCEPTION 'Unexpected active privacy notice. Verify the current publication before continuing.';
  END IF;
  UPDATE public.mmi_privacy_notices SET is_active = FALSE, updated_at = clock_timestamp()
  WHERE version = v_active.version;
  INSERT INTO public.mmi_privacy_notices (
    version, processor_name, notice_text, retention_mode, retention_days, published_at, is_active
  ) VALUES (
    v_version, v_processors, v_text, v_active.retention_mode, v_active.retention_days, clock_timestamp(), TRUE
  );
END;
$publish$;

COMMIT;
