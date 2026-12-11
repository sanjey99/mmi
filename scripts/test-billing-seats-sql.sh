#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
pg_bin=${PG_BIN:-$(pg_config --bindir)}
cluster=$(mktemp -d /tmp/mmi-billing-seats.XXXXXX)
database=mmi_billing_seat_proof

run_pg() {
  local utility=$1
  shift
  env -i PATH="$PATH" LC_ALL=C "$pg_bin/$utility" "$@"
}

cleanup() {
  if run_pg pg_ctl -D "$cluster/data" status >/dev/null 2>&1; then
    if ! run_pg pg_ctl -D "$cluster/data" -m fast -w -t 15 stop >/dev/null; then
      echo "Test database could not be stopped. Retained at $cluster" >&2
      return 1
    fi
  fi
  rm -rf -- "$cluster"
}
trap cleanup EXIT

run_pg initdb -D "$cluster/data" -A trust -U postgres --no-locale --encoding=UTF8 >/dev/null
run_pg pg_ctl -D "$cluster/data" -l "$cluster/postgres.log" -o "-h '' -k $cluster" -w -t 20 start >/dev/null
connection=(--host="$cluster" --port=5432 --username=postgres --no-password)
run_pg createdb "${connection[@]}" "$database"
sql() {
  run_pg psql -X -qAt -v ON_ERROR_STOP=1 "${connection[@]}" --dbname="$database" "$@"
}
sql -c "ALTER DATABASE $database SET app.mmi_billing_seat_proof = 'local_only'"

fixture=(--file="$repo_root/tests/sql/billing_seat_capacity.local.sql")
if [[ ${1:-} == --trial-retention ]]; then
  sql --file="$repo_root/tests/sql/billing_trial_claim_retention.local.sql"
  echo 'Billing trial claim retention local SQL proof passed.'
  exit
fi
if [[ ${1:-} == --baseline ]]; then
  sql "${fixture[@]}"
  exit
fi
waitlist=(-v apply_waitlist=1)
if [[ ${1:-} == --without-waitlist ]]; then
  waitlist=()
fi
sql -v apply_capacity=1 -v test_waitlist=1 ${waitlist[@]+"${waitlist[@]}"} "${fixture[@]}"

pids=()
for account in {52..61}; do
  sql -c "SET ROLE service_role;
    SELECT public.mmi_reserve_billing_checkout(user_id, 'starter', false, repeat('f', 64), 'price_Fixture')->>'result'
    FROM public.mmi_billing_accounts WHERE stripe_customer = 'cus_fixture_$account';" >"$cluster/result-$account" &
  pids+=("$!")
done
for pid in "${pids[@]}"; do
  wait "$pid"
done
results=$(cat "$cluster"/result-*)
if [[ $(awk '$0 == "new" {count++} END {print count+0}' <<<"$results") != 1 ||
      $(awk '$0 == "waitlist" {count++} END {print count+0}' <<<"$results") != 9 ]]; then
  echo "Expected one seat reservation and nine waitlist responses; got $results" >&2
  exit 1
fi

echo 'Billing seat capacity proof passed. Ten concurrent checkouts received one seat and nine waitlist responses.'

# Restore the fixture to one available seat before testing queue priority.
sql -c "UPDATE public.mmi_billing_checkouts SET state='expired' WHERE state='open'"
if [[ ${1:-} == --without-offers ]]; then
  sql --file="$repo_root/tests/sql/billing_waitlist_offers.local.sql"
else
  sql -v apply_offers=1 --file="$repo_root/tests/sql/billing_waitlist_offers.local.sql"
  echo 'Waitlist proof passed. The oldest eligible applicant received the reserved seat and retries reused the same offer.'
fi

if [[ ${1:-} == --without-marketing ]]; then
  sql --file="$repo_root/tests/sql/billing_waitlist_marketing.local.sql"
else
  sql -v apply_marketing=1 --file="$repo_root/tests/sql/billing_waitlist_marketing.local.sql"
  echo 'Waitlist marketing proof passed. In-flight updates preserve consent withdrawal and failed syncs back off.'
fi

sql --file="$repo_root/tests/sql/billing_waitlist_schedule.local.sql"
echo 'Waitlist scheduling proof passed using stubbed Vault, Cron and HTTP services.'

if [[ ${1:-} == --without-scoring-reserve ]]; then
  sql --file="$repo_root/tests/sql/billing_scoring_reserve.local.sql"
else
  sql -v apply_scoring_reserve=1 --file="$repo_root/tests/sql/billing_scoring_reserve.local.sql"
  echo 'Paid scoring reserve proof passed. Starter, Plus and remaining seats retain their scoring allocation.'
fi
