#!/usr/bin/env node
/**
 * Disposable local capacity proof for the public launch assumptions.
 *
 * It never accepts a connection string. Every run creates an isolated
 * PostgreSQL cluster on a private Unix socket, loads the recovered billing
 * baseline and destroys the cluster before it exits.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const seatProof = resolve(root, 'scripts/test-billing-seats-sql.sh');
const seatFixture = resolve(root, 'tests/sql/billing_seat_capacity.local.sql');
const reserveSql = resolve(root, 'supabase/reconciliation/20261204_billing_scoring_reserve.sql');
// The reviewed fixture explicitly refuses every database name except this
// marker. A private cluster makes the marker safe to reuse.
const database = 'mmi_billing_seat_proof';
const run = (file, args, options = {}) => execFileAsync(file, args, {
  env: { PATH: process.env.PATH, LC_ALL: 'C' },
  maxBuffer: 1024 * 1024,
  ...options,
});

async function postgres(binaryDirectory, command, args) {
  return run(resolve(binaryDirectory, command), args);
}

async function main() {
  const pgBin = process.env.PG_BIN || (await run('pg_config', ['--bindir'])).stdout.trim();
  // This established proof creates 61 synthetic Auth records, exercises the
  // 50th/51st-seat boundary, and races ten independent checkout processes for
  // the final available seat.
  const established = await run('bash', [seatProof], {
    cwd: root,
    env: { PATH: process.env.PATH, LC_ALL: 'C', PG_BIN: pgBin },
  });
  for (const phrase of [
    'Billing seat capacity proof passed. Ten concurrent checkouts received one seat and nine waitlist responses.',
    'Paid scoring reserve proof passed. Starter, Plus and remaining seats retain their scoring allocation.',
  ]) {
    if (!established.stdout.includes(phrase)) throw new Error(`Established capacity proof did not report: ${phrase}`);
  }
  const trialRetention = await run('bash', [seatProof, '--trial-retention'], {
    cwd: root,
    env: { PATH: process.env.PATH, LC_ALL: 'C', PG_BIN: pgBin },
  });
  if (!trialRetention.stdout.includes('Billing trial claim retention local SQL proof passed.')) {
    throw new Error('Billing trial-claim retention proof did not complete.');
  }

  const cluster = await mkdtemp(resolve(tmpdir(), 'mmi-launch-capacity-'));
  const dataDirectory = resolve(cluster, 'data');
  const connection = ['--host', cluster, '--port', '5432', '--username', 'postgres', '--no-password', '--dbname', database];
  let running = false;

  const psql = (args) => postgres(pgBin, 'psql', ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', ...connection, ...args]);
  try {
    await postgres(pgBin, 'initdb', ['-D', dataDirectory, '-A', 'trust', '-U', 'postgres', '--no-locale', '--encoding=UTF8']);
    await postgres(pgBin, 'pg_ctl', ['-D', dataDirectory, '-l', resolve(cluster, 'postgres.log'), '-o', `-h '' -k ${cluster}`, '-w', '-t', '20', 'start']);
    running = true;
    await postgres(pgBin, 'createdb', [...connection.slice(0, -2), database]);
    await psql(['-c', `ALTER DATABASE ${database} SET app.mmi_billing_seat_proof = 'local_only'`]);
    await psql(['-v', 'apply_capacity=1', '-f', seatFixture]);
    await psql(['-f', reserveSql]);

    const proof = `
BEGIN;
UPDATE public.mmi_billing_settings
SET enforce_access = true, protect_paid_scoring = true, checkout_seat_limit = 50
WHERE singleton;
WITH ranked AS (
  SELECT user_id, row_number() OVER (ORDER BY stripe_customer)::integer AS number
  FROM public.mmi_billing_accounts
)
UPDATE public.mmi_billing_accounts a
SET status = CASE WHEN ranked.number <= 50 THEN 'active' ELSE NULL END,
    access_until = CASE WHEN ranked.number <= 50 THEN clock_timestamp() + interval '7 days' ELSE NULL END,
    stripe_subscription = CASE WHEN ranked.number <= 50 THEN 'sub_capacity_' || ranked.number ELSE NULL END,
    observed_at = CASE WHEN ranked.number <= 50 THEN clock_timestamp() ELSE NULL END,
    plan = CASE
      WHEN ranked.number BETWEEN 1 AND 20 THEN 'starter'
      WHEN ranked.number BETWEEN 21 AND 40 THEN 'plus'
      WHEN ranked.number BETWEEN 41 AND 50 THEN 'unlimited'
      ELSE NULL
    END
FROM ranked WHERE a.user_id = ranked.user_id;
WITH confirmed AS (
  SELECT user_id, row_number() OVER (ORDER BY stripe_customer) AS number
  FROM public.mmi_billing_accounts
  WHERE status = 'active'
)
UPDATE auth.users u
SET email = 'capacity-' || confirmed.number || '@example.test', email_confirmed_at = clock_timestamp()
FROM confirmed WHERE u.id = confirmed.user_id;
DELETE FROM public.mmi_public_scoring_account_days;
INSERT INTO public.mmi_public_scoring_account_days (user_id, utc_day, response_count, attempt_count)
WITH active_scoring_users AS (
  SELECT user_id, plan, row_number() OVER (ORDER BY stripe_customer)::integer AS number
  FROM public.mmi_billing_accounts WHERE status = 'active'
)
SELECT user_id, (clock_timestamp() AT TIME ZONE 'UTC')::date, 0,
  CASE WHEN plan = 'starter' THEN 12 ELSE 45 END
FROM active_scoring_users
WHERE number BETWEEN 1 AND 5 OR number BETWEEN 21 AND 25;
DO $$
DECLARE
  v_requested public.mmi_public_scoring_limits := ROW(10, 20, 2500, 10);
  v_unlimited public.mmi_public_scoring_limits;
  v_starter public.mmi_public_scoring_limits;
  v_plus public.mmi_public_scoring_limits;
  v_unlimited_user uuid := (SELECT user_id FROM public.mmi_billing_accounts WHERE status = 'active' AND plan = 'unlimited' LIMIT 1);
  v_starter_user uuid := (SELECT user_id FROM public.mmi_billing_accounts WHERE status = 'active' AND plan = 'starter' LIMIT 1);
  v_plus_user uuid := (SELECT user_id FROM public.mmi_billing_accounts WHERE status = 'active' AND plan = 'plus' LIMIT 1);
BEGIN
  ASSERT (SELECT count(*) FROM auth.users WHERE email_confirmed_at IS NOT NULL) = 50, 'Expected 50 confirmed signup-equivalent accounts';
  ASSERT (SELECT count(*) FROM public.mmi_billing_accounts WHERE status = 'active') = 50, 'Expected 50 active subscription records';
  ASSERT (SELECT count(*) FROM public.mmi_public_scoring_account_days) = 10, 'Expected 10 active scoring users';
  ASSERT (SELECT count(*) FROM public.mmi_billing_accounts WHERE status = 'active' AND plan = 'unlimited') = 10, 'Expected 10 active Unlimited users';
  v_starter := public.mmi_billing_scoring_limits(v_starter_user, clock_timestamp(), v_requested);
  v_plus := public.mmi_billing_scoring_limits(v_plus_user, clock_timestamp(), v_requested);
  v_unlimited := public.mmi_billing_scoring_limits(v_unlimited_user, clock_timestamp(), v_requested);
  ASSERT v_starter.responses_per_account_day = 15 AND v_starter.attempts_per_account_day = 30, 'Starter allowance changed';
  ASSERT v_plus.responses_per_account_day = 30 AND v_plus.attempts_per_account_day = 60, 'Plus allowance changed';
  -- Five Starter users retain 18 attempts, five Plus users retain 15, and
  -- the remaining 30 lower-plan subscribers retain their full entitlement.
  ASSERT v_unlimited.claims_per_day = 985, 'Unlimited capacity failed to reserve 1,515 paid attempts';
  ASSERT v_unlimited.concurrent_claims = 8, 'Unlimited concurrency failed to leave paid headroom';
END $$;
COMMIT;
`;
    await psql(['-c', proof]);
    process.stdout.write([
      'Launch capacity proof passed.',
      'Synthetic local evidence: 50 confirmed signup-equivalent records, 50 active subscriptions, and 10 active scoring users.',
      'Paid capacity result: Unlimited receives 985 of 2,500 daily claims after 1,515 Starter/Plus attempts are reserved.',
      'Checkout race result: 10 simultaneous final-seat requests produced one checkout and nine waitlist responses.',
    ].join('\n') + '\n');
  } finally {
    if (running) {
      try {
        await postgres(pgBin, 'pg_ctl', ['-D', dataDirectory, '-m', 'fast', '-w', '-t', '15', 'stop']);
      } catch (error) {
        throw new Error('Unable to stop the disposable PostgreSQL cluster at ' + cluster, { cause: error });
      }
    }
    await rm(cluster, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : error}\n`);
  process.exitCode = 1;
});
