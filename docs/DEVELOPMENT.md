# Development

## Requirements and setup

- Node.js **22.18+** and npm. CI uses Node 22; the Node test suite executes TypeScript directly.
- A disposable Supabase development project for connected application work.
- PostgreSQL command-line binaries for the optional isolated SQL proofs.

```bash
npm ci
cp .env.example .env
```

Fill in `.env` with your own development project's URL and publishable key. The historical `EXPO_PUBLIC_SUPABASE_ANON_KEY` name accepts the Supabase publishable key. Leave the model profile at `default` for ordinary development. Keep optional CAPTCHA disabled until a matching development provider configuration exists.

```bash
npm run web
```

All `EXPO_PUBLIC_*` values are public browser configuration. Service-role credentials, AI provider keys, SMTP passwords, and private database URLs belong in local or hosted secret storage, never in that namespace or Git.

## Backend setup boundaries

The frontend install does not create a database, seed a question bank, deploy Edge Functions, or configure email. Review the [migrations](../supabase/migrations/), [reconciliation artifacts](../supabase/reconciliation/), and [function sources](../supabase/functions/) against a disposable project's actual schema before applying changes.

Historical schema evolution includes prerequisites and reconciliation work that cannot be assumed to exist in a fresh project. There is no supported one-command hosted bootstrap. Do not blindly replay the migration directory, run a hosted database push, or point test fixtures at a shared backend.

Private question-bank imports are intentionally absent from Git. The repository retains [converters and manifests](../supabase/imports/20260825_med_interview_question_bank/) so import validation can be reviewed without publishing source content. Supply only content you are authorized to use in your own environment.

## Testing

The standard checks do not require production credentials:

```bash
npm test
npm run typecheck
```

`npm test` runs the Node and Vitest suites. `npm run typecheck` checks both the application and selected Edge Function handlers. Optional coverage thresholds are available through `npm run test:coverage`.

### Synthetic browser checks

The Playwright suite runs against a local application with intercepted Supabase requests. A reproducible static-build run uses the same synthetic values as CI:

```bash
export EXPO_NO_DOTENV=1
export EXPO_PUBLIC_SUPABASE_URL=https://e2e.supabase.co
export EXPO_PUBLIC_SUPABASE_ANON_KEY=synthetic-publishable-key
export EXPO_PUBLIC_AI_MODEL_PROFILE=default
export EXPO_PUBLIC_REGISTRATION_ENABLED=true
export EXPO_PUBLIC_AUTH_CAPTCHA_ENABLED=false
export EXPO_PUBLIC_TURNSTILE_SITE_KEY=
npm run build:test
npx playwright install chromium
npm run test:e2e -- --config=playwright.ci.config.ts
```

Run those commands in a dedicated terminal session so synthetic values do not carry into connected development or deployment. The CI configuration starts its own local static server from the separate ignored directory `dist-test/` and disables traces, screenshots, and video. Never publish a build made with synthetic configuration as a connected application.

The [CI workflow](../.github/workflows/ci.yml) also tests CAPTCHA enabled and disabled against local provider stubs. Its public synthetic site key is test configuration, not a live anti-bot setup. Automated accessibility checks cover machine-detectable issues; device, microphone, keyboard, and screen-reader checks still need human testing.

### Isolated PostgreSQL proofs

These scripts create fresh temporary PostgreSQL clusters using private Unix sockets. They do not accept a hosted connection as their test target:

```bash
node scripts/test-operations-sql.mjs
node scripts/test-public-scoring-sql.mjs
node scripts/test-candidate-mmi-activity-sql.mjs
node scripts/test-candidate-mmi-start-limits-sql.mjs
```

Install PostgreSQL binaries and make `pg_config` available, or set `PG_BIN` to their absolute directory. The proofs exercise real grants, row-level security, scoring admission, activity isolation, and station-start concurrency. Review each script's output and cleanup behavior if a proof fails.

The separate [adversarial local proof guide](MMI-SUPABASE-ADVERSARIAL-LOCAL-PROOF.md) documents its required pre-cutover catalog, explicit disposable-database marker, and sole supported runner. Its fixtures must not be run directly or against a hosted database.

### Credential-gated integration checks

`npm run test:integration:mutating` is a separate guarded suite for a disposable local Supabase environment. It skips when unconfigured and rejects partial or unsafe configuration. Read the [environment guard](../tests/integration/requireLocalMutationEnvironment.ts), [mutation safety checks](../tests/integration/mutationTestSafety.ts), and [runner](../scripts/run-mutating-integration-tests.mjs) before supplying local test credentials.

These checks create or modify fixtures and account roles. They must never target production, a shared backend, or real user records. Keep credentials and generated browser state, traces, reports, database exports, and answer content outside Git and public CI artifacts.

### Cofounder workbook import

The web app exposes **Profile → Workbook import** to administrators and accounts listed in `public.mmi_workbook_editors`. After applying the workbook migration, grant access once per cofounder by inserting their profile UUID as `user_id` in that table. This grants workbook access without granting administrator access.

Use the existing `.xlsx` layout with the `stations`, `sub_questions`, and `marking_criteria` worksheets. Keep the same IDs when editing existing content. Preview compares the upload with the current station bank, shows workbook row issues, and classifies each station. Workbook editors share the saved drafts list and can review and publish a complete batch from that list. A conflict requires a fresh preview. The `panel_questions` worksheet belongs to the separate Panel Library.

Set `action=archive` on the `stations` row to remove a station from future practice. On `sub_questions`, use `replace` with the same question ID and slot to retire the previous prompt while preserving history. An ID with no saved version, rubric, or attempt can also be removed with `remove` and replaced by a new row in the same slot. Published stations require five questions with marking criteria.

Preview reports invalid image URLs, university tags and model answers against the affected station. Correct and re-upload the workbook, or exclude conflicting stations and preview the remaining batch. Opening a saved draft for publication checks it again before the editor confirms.

Run the database proof with `bash scripts/test-mmi-workbook-import-sql.sh`. The script uses a disposable, socket-only PostgreSQL instance. Set `PG_BIN` to the PostgreSQL binary directory when `pg_config --bindir` points elsewhere.

## Production builds

`npm run build` writes the static web export to ignored `dist/`. Each build clears the Metro cache and checks the public settings embedded in the JavaScript referenced by the exported HTML before replacing the previous distribution. CI exports use `npm run build:test` and write only to `dist-test/`. Public settings require a fresh export after each change. Review configuration before deploying; frontend build success alone does not verify backend schema, provider credentials, email delivery, retention scheduling, or human release checks.

The main app is hosted by the `interview-station-production` Cloudflare Worker at `https://www.theinterviewstation.com`. The bare domain redirects to `www`. This Worker uses a manual asset deployment. After merging, build the release commit with the production public settings and upload that export to the production Worker. The export includes an HTML file for each fixed route so confirmation and recovery links work on direct visits. Expo copies `public/_headers` into the export for [Cloudflare's static asset headers](https://developers.cloudflare.com/workers/static-assets/headers/). Compare the SHA-256 of the script referenced by the live homepage to the one referenced by the local export. Verify `/signup`, `/plans`, `/privacy`, and `/auth/callback` directly on the canonical host, including `Cache-Control: no-store` on the callback.

Supabase Auth and Edge Function configuration are separate from the web export. Use the canonical origin for the Auth Site URL, the exact `/auth/callback`, `/auth/callback?type=recovery`, and `/auth/callback?type=signup` redirects, and the Edge Functions' `APP_ALLOWED_ORIGINS` list. Production Auth uses the `send-auth-email` hook to deliver through Resend. With the hook active, Supabase does not render the dashboard templates. The tracked templates are fallback files. Local contract tests also render confirmation, invitation and recovery mail from the captured hook with synthetic events and check each callback against the app. Verify the deployed hook's origin mapping and rendered links when changing the domain. Keep account-action credentials in URL fragments and production credentials in hosted secret storage.

Follow the [security policy](../SECURITY.md) for handling sensitive findings. Do not use a forced dependency upgrade to bypass an audit result; review compatibility and rerun the relevant checks.

### Opening public registration

Notice version `2026-12-12.2` updates the support address for privacy requests, billing and cancellations. The scorer uses OpenAI's API and the primary Supabase database is in Singapore (`ap-southeast-1`). Check these settings before changing providers or regions and publish a new notice version when the data flow changes. Account-specific provider retention periods and transfer agreements need separate evidence. [Supabase regions](https://supabase.com/docs/guides/platform/regions) · [OpenAI API data controls](https://developers.openai.com/api/docs/guides/your-data)

Public registration requires both **Allow new users to sign up** in hosted Supabase Auth and the public registration setting in the web export. Both default to closed in a fresh environment. Production uses public signup, Turnstile and Stripe checkout. Verify checkout, cancellation, webhook replay and trial retention in staging before changing billing settings. Track the operator identity, provider regions, transfer arrangements, and actual log and backup retention with the published notice version. Record any children's privacy review separately with its actual status.

Reconcile the notice and scoring migrations against the release database. Verify the active published notice and processor details match the release, confirm the retention job is healthy, set the provider's current input, cached-input and output prices, and check the budget and global daily claim cap against projected traffic. Run a synthetic five-answer station on an approved staging account and confirm that five usable assessments arrive.

Enable email confirmation and Turnstile verification in Supabase. In staging, check that a signup without a valid challenge is rejected, then use a designated test inbox to confirm an account and recover a password through the active Resend hook. Check the canonical host and callback type on each delivered link. Keep token hashes, full links and message contents out of the release record. Enable hosted signup and build with `EXPO_PUBLIC_REGISTRATION_ENABLED=true`, `EXPO_PUBLIC_AUTH_CAPTCHA_ENABLED=true`, and the matching public site key when those checks pass. Confirm the canonical callback returns `Cache-Control: no-store` and `Content-Security-Policy: frame-ancestors 'none'` after deploying. To close access again, disable hosted signup first and rebuild with registration off. [Supabase signup settings](https://supabase.com/docs/guides/local-development/cli/config#authenable_signup) · [Send Email Hook](https://supabase.com/docs/guides/auth/auth-hooks/send-email-hook)

### Handling account access, export and deletion

1. Accept requests at sanjey@theinterviewstation.com. Confirm ownership by sending a fresh challenge to the **verified address on the Auth account** and checking the reply. Never request the user's password, sign-in links, or access tokens. Resolve ambiguous accounts before accessing records. Use the verified Auth user UUID for every database step.
2. For an export, use restricted operator access to collect the account profile, onboarding acknowledgement, practice sessions and their responses, scores, justifications and evidence excerpts. Include applicable usage records, tester reports, billing and trial records, and support correspondence. Join child rows through this user's session IDs. Check every parent ID, remove other people's information, credentials and internal secrets, then send the export from the support mailbox to the verified address as the only recipient. For the rehearsal, compare the received attachment’s SHA-256 with the local export. Delete the temporary export after verifying delivery.
3. For deletion, confirm the requested scope and any need for an export first. Locate associated support mail, delivery records and free-text tester reports **before** removing the account. Tester reports can survive with a null user ID, so delete the identified reports as part of closure. For a paid account, handle subscription cancellation in Stripe and confirm the outcome before deleting its local customer mapping. Trial claims can survive Auth deletion. Their coded identifiers expire 180 days from the claim, including for active subscriptions. Check the daily job when handling a request that involves a trial. Record and explain any retention required for invoices or dispute handling. Use Auth user management to remove the verified UUID. Check profile, station, response, acknowledgement and usage rows afterward. Resolve blocking references and recheck instead of reporting success after an error. Check storage ownership if present. [Supabase user management](https://supabase.com/docs/guides/auth/managing-user-data)
4. Process any matching provider records through the provider's approved support or deletion process. Distinguish live records from logs or backups that expire on a provider schedule. Tell the requester what was completed and what still awaits expiry or provider action. Move the team’s matching messages to Gmail Trash within 30 days of closure as the operational target. Check Inbox, Spam, Sent and Trash for the exact case in the support mailbox. Gmail normally removes messages after 30 days in Trash. The requester’s mailbox and the delivery provider have separate retention. Protect any outstanding case separately and record the reason for retaining it.
5. Before opening access, rehearse the full process with a designated staging account and a second control account. Confirm the export contains only the first user's records, complete deletion, verify the control account still works, and record the date and outcome without copying personal data into CI or Git.

#### Database-layer staging rehearsal

On 5 December 2026, two collision-checked disposable staging fixtures were used for the database layer of the export and deletion path. The subject export contained its profile, MMI station session, response, runtime counter, and tester-feedback record. It excluded the control account. Deleting the subject Auth account removed its profile, session, response, and runtime counter, and detached its tester-feedback record as designed. The control account and all of its fixture records remained available after that deletion. Both fixtures and their tester-feedback records were then removed.

#### Hosted account rehearsal on 5 December 2026

Two new staging candidates registered through the app and confirmed their respective email links. The operator exported the subject’s account, profile, station, response, usage and tester-feedback data using an allowlist. The private export contained the subject’s synthetic answer and excluded the control’s identity and marker, password hashes and session credentials.

The operator removed the subject’s identified feedback and deleted that account through Supabase Auth. A readback by the original IDs found no subject Auth account, profile, station, response, runtime counter or feedback. The control’s distinct profile and feedback survived. The control then used its recovery email, set a new password, and signed in through the ordinary staging login form. After verification the operator removed the control, its feedback and the temporary export.

The fixtures had no paid subscriptions or trial claims. The rehearsal covered Supabase and the operator-private export. It did not test external export delivery, removal of support or delivery mail, or expiry from provider logs or backups.

On 11 December 2026, the designated requester’s staging confirmation was moved to Gmail Trash. An independent readback found the subject’s confirmation in Trash and the control’s confirmation outside Trash. The support mailbox requires separate verification.

On 12 December 2026, a hosted staging transaction tested two synthetic active trial customers. The cleanup removed the older claim and its checkout email digest, retained the newer claim, and allowed both a duplicate claim callback and a subscription renewal for the original checkout. The transaction rolled back and an independent readback found zero fixture rows. A separate cleanup against the four existing staging claims removed zero records and recorded success.

On 12 December 2026 the new support mailbox received a synthetic export request in Spam. Support sent a fresh challenge to the designated requester, checked the reply, and delivered the JSON attachment to that address alone. The received bytes and SHA-256 matched the restricted working export, which was then removed. Separate readbacks found all three case conversations in support Trash and five case messages in requester Trash. The control confirmation remained outside Trash. The check covered Gmail’s recoverable Trash and did not measure final provider expiry.
