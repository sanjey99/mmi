# Interview Station billing recovery

Cloudflare production uses manual asset uploads from the public web build. GitHub tracks the current frontend. The reconciliation files preserve the deployed Supabase billing baseline and the follow-up SQL and dispatcher for the paid launch.

| File | Use |
| --- | --- |
| `20261204_hosted_mmi_billing.bundle.js` | Production billing Edge Function export. Preserve its environment settings and webhook URL when rebuilding. |
| `20261204_hosted_send_auth_email.bundle.js` | Production auth hook export. The hook sends via Resend. |
| `20261204_hosted_billing_baseline.sql` | Billing tables, six functions and access grants recovered from staging. The function bodies and execute grants match production. Use this for local testing. |
| `20261204_hosted_billing_scoring_snapshot.sql` | Billing-aware production scoring and station functions. Reconcile them with the tracked scoring and retention migrations before applying replacements. |
| `20261204_billing_checkout_seats.sql` | Applied to staging. It fails when the current checkout function differs from the verified release. |
| `20261204_billing_waitlist.sql` | Applied to staging. Authenticated intake stores the verified account email and an optional, separate choice to receive news. |
| `20261204_billing_waitlist_offers.sql` | Applied to staging with offers disabled. It offers open seats in signup order and holds each offer for up to 24 hours. |
| `20261204_billing_waitlist_marketing.sql` | Applied to staging. It retries failed syncs and removes withdrawn consent from the dedicated Resend segment. |
| `20261205_waitlist_private_http.sql` | Applied to staging. Installs HTTP in a schema inaccessible to the application API roles. |
| `20261204_schedule_waitlist_dispatch.sql` | Applied to staging. Calls the dispatcher using its Vault token through private HTTP. The separate contact job runs on a staggered five-minute schedule when active. |
| `20261204_billing_scoring_reserve.sql` | Applied to staging with the reserve disabled. It protects unused Starter and Plus attempts and keeps capacity for seats that could become Plus customers. |

Staging database verification confirmed the 50-seat setting, row-level security, authenticated waitlist intake, and service-only checkout reservation. A rollback test verified a full checkout returns `waitlist` and duplicate submissions create one entry without marketing consent. The seat limit returned to 50 and the waitlist remained empty.

The public-registration frontend is live. The release checks verified direct signup and callback routes plus staging registration, confirmation, password recovery and five scored responses. Checkout is disabled in production. The privacy update and the staging account export and deletion rehearsal are recorded in [PR #24](https://github.com/sanjey99/mmi/pull/24).

The `mmi-waitlist-dispatch` function is deployed to staging with its scoped token check. The anonymous request check returned HTTP 401 and an authenticated scheduler call returned `no_offer` while offers were disabled. On 5 December 2026 (Singapore time), Resend recorded an actual staging offer to `delivered@resend.dev` as delivered. The staging database acknowledged the simulated offer and closed the fixture. The five-minute seat-offer job is installed and paused. The production seller details are deferred while business registration is in progress.

The browser test with synthetic billing confirmed that a full checkout offers the waitlist with marketing consent off by default. A live staging test on 5 December 2026 verified that the scoped dispatcher added `delivered@resend.dev` to **Interview Station staging waitlist** after opt-in and removed it after withdrawal. The dispatcher returned `synced` for both updates. Supabase confirmed withdrawn consent, zero pending contact jobs, and a `no_contact` response from the empty queue. The five-minute `mmi-waitlist-contacts` job is installed and paused.

## Verify in staging

1. Keep live Stripe checkout disabled. Public registration is live independently. Test the `/plans` route against the existing Stripe sandbox. Confirm the staged build points to the staging Supabase project before enabling `EXPO_PUBLIC_BILLING_ENABLED`. The staging-only Wrangler configuration serves `dist` with SPA routing. Run `wrangler deploy --config wrangler.staging.jsonc --dry-run` against a verified staging build before deployment. Keep the existing Cloudflare Access policy on the staging hostname.
2. Inspect pending or abandoned Stripe Checkout sessions before enabling the seat limit. An open checkout or trial holds one of the 50 places. A scheduled cancellation holds the seat until Stripe confirms cancellation. Use Stripe state to reconcile expired or abandoned holds before releasing them.
3. Run `bash scripts/test-billing-seats-sql.sh` against a disposable local PostgreSQL cluster. In staging, test both paid and trial checkout, webhook retries, portal cancellation, and the 50th and 51st checkouts. Follow a cancellation through the next access expiry to verify that a place reopens.
4. Apply the seat-offer and marketing SQL after the checkout and intake SQL. Deploy `mmi-waitlist-dispatch` with its separate `MMI_WAITLIST_DISPATCH_TOKEN` in Edge secrets and the gateway legacy JWT check disabled for this function. Set `MMI_WAITLIST_FROM` to a verified sender. Offer emails use the existing `RESEND_API_KEY` and `BILLING_APP_ORIGIN`. Marketing sync uses a separate `MMI_WAITLIST_CONTACTS_API_KEY` and the dedicated `MMI_WAITLIST_SEGMENT_ID`. Install the private HTTP extension and scheduler wrapper, then test authentication, delivery and consent withdrawal using disposable addresses. Start the jobs only after their respective tests pass.
5. The managed **Interview Station staging** Turnstile widget is restricted to `interview-station-staging.sanjeychrysh.workers.dev`. Build the staging frontend with the public site key before saving the matching secret and enabling verification in staging Supabase Auth. Test normal signup, rejection with a missing or expired token, confirmation and password recovery. Use synthetic records for the 50-signup and 10-active-user load tests. The verified Resend sender has a 100-email daily shared allowance, which also has to cover sign-in support, retries and recovery.

## Local capacity verification

Run `node scripts/test-launch-capacity-local.mjs` on a host with PostgreSQL binaries. On 5 December 2026, the private disposable cluster verified 50 confirmed signup-equivalent records, 10 active scoring users, and a full 50-seat subscription mix. Starter retained 15 responses and 30 attempts. Plus retained 30 responses and 60 attempts. In the tested mix, the Unlimited pool stopped at 985 of 2,500 attempts while preserving 1,515 lower-tier attempts. This exercises the database rules using synthetic rows. Hosted signup, email throttling and concurrent provider latency still need measurement.

## Paid scoring capacity

The OpenAI dashboard shows a US$40 hard cap per calendar month on the Interview Station `mmi` key. Production scoring currently caps admissions at 500 attempts per UTC day and 10 concurrent attempts. Starter offers 15 questions a day and Plus offers 30. Unlimited offers unlimited questions and stations, with AI feedback subject to shared scoring capacity. At 50 paying customers, protect the Starter and Plus allowances before allowing Unlimited to consume the remaining shared pool.

The OpenAI project currently shows 10,000 requests and 10 million tokens per minute for GPT-4o mini and GPT-6 Luna. The application caps and spend ceiling are the tighter limits for this launch.

The 68 recent production usage records give a GPT-4o mini p95 estimated cost of US$0.00045431 per score. Repricing the same input and output tokens at GPT-6 Luna rates gives an estimated p95 of US$0.00033747 per score before any changes in token usage. Fifty Plus customers taking all 30 scores daily can require 46,500 successful calls in a 31-day month. The Luna repricing gives US$15.69 if every call costs that p95 and US$31.38 if all answers take two calls at that cost.

On 5 December 2026 the existing staging OpenAI credential completed direct GPT‑6 Luna requests with synthetic assessment prompts. One initial request hit the PostgreSQL HTTP transport’s five-second timeout and a fresh request succeeded after applying the timeout in the same SQL statement. Completed requests used low reasoning effort, a 4,096-token output ceiling and a strict four-criterion response schema. Three samples with confirmed valid rubric envelopes used 528–613 input tokens and 262–365 completion tokens. A longer successful sample used 1,156 input and 374 completion tokens. The three timed completions took 2.7–4.1 seconds. The observed requests cost US$0.00019–0.00030 each at US$0.10 input and US$0.50 output per million tokens. Completion totals include reasoning tokens. At the highest observed cost, 46,500 calls would cost about US$14.07, or US$28.14 if every score used two equally priced calls.

The sample used the staging credential directly. It did not change the configured model or exercise the deployed scoring handler, persistence or ten-user throughput. The budget comparison is directional. Before enabling paid scoring, benchmark the deployed function with varied synthetic responses, confirm valid persisted assessments, and test the daily pool with retries and beta traffic.

OpenAI lists January 14, 2027 for the GPT-4o mini shutdown. The application supports Luna request parameters locally. Measure token usage including reasoning tokens, score quality, valid completion rate, and peak throughput on a synthetic staging set before changing the production model or budget. Set the paid launch pool and monthly ceiling from those results, and verify that a heavy user cannot exhaust the capacity reserved for Starter and Plus.

[OpenAI deprecation schedule](https://developers.openai.com/api/docs/deprecations) · [GPT‑6 Luna model and pricing](https://developers.openai.com/api/docs/models/gpt-6-luna) · [Resend contacts and segments](https://resend.com/docs/api-reference/contacts/add-contact-to-segment)
