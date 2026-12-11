#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

pg_bin="${PG_BIN:-$(pg_config --bindir)}"
proof_dir="$(mktemp -d /tmp/mmi-workbook-proof.XXXXXX)"
cleanup() {
  "$pg_bin/pg_ctl" -D "$proof_dir/data" -m immediate -w stop >/dev/null 2>&1 || true
  rm -rf -- "$proof_dir"
}
trap cleanup EXIT
"$pg_bin/initdb" -D "$proof_dir/data" -A trust -U postgres --no-locale --encoding=UTF8 >/dev/null
"$pg_bin/pg_ctl" -D "$proof_dir/data" -l "$proof_dir/postgres.log" -o "-h '' -k $proof_dir" -w start >/dev/null
query=("$pg_bin/psql" -X -q -h "$proof_dir" -U postgres -d postgres -v ON_ERROR_STOP=1)

"${query[@]}" <<'SQL'
CREATE SCHEMA auth;
CREATE SCHEMA extensions;
CREATE EXTENSION "uuid-ossp" SCHEMA extensions;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS
  $$ SELECT current_setting('request.jwt.claim.role',true) $$;
CREATE TABLE public.profiles(id uuid PRIMARY KEY, is_admin boolean NOT NULL);
CREATE TYPE public.question_difficulty AS ENUM ('foundation','intermediate','advanced');
SQL

awk '/^CREATE TABLE IF NOT EXISTS public.mmi_stations/{keep=1} /^CREATE TABLE IF NOT EXISTS public.roleplay_stations/{keep=0} keep' \
  supabase/migrations/20260817000000_capture_mmi_content_schema.sql | "${query[@]}"
"${query[@]}" <<'SQL'
ALTER TABLE public.mmi_stations ADD COLUMN source_namespace text, ADD COLUMN source_manifest_sha256 text,
  ADD COLUMN content_version integer NOT NULL DEFAULT 1, ADD COLUMN archived_at timestamptz;
ALTER TABLE public.mmi_sub_questions ADD COLUMN source_namespace text, ADD COLUMN source_manifest_sha256 text,
  ADD COLUMN source_time_limit_sec integer NOT NULL DEFAULT 120, ADD UNIQUE(station_id,order_num);
CREATE TABLE public.candidate_mmi_station_prompt_snapshots(
  sub_question_id text REFERENCES public.mmi_sub_questions(sub_q_id), prompt_text text NOT NULL);
CREATE TABLE public.mmi_scoring_rubrics(standard_sub_q_id text REFERENCES public.mmi_sub_questions(sub_q_id));
CREATE TABLE public.mmi_prompt_attempts(standard_sub_q_id text REFERENCES public.mmi_sub_questions(sub_q_id));
CREATE TABLE public.mmi_attempt_prompt_snapshots(standard_sub_q_id text REFERENCES public.mmi_sub_questions(sub_q_id));
SQL

awk '/^CREATE TABLE public.mmi_marking_criteria/{keep=1} /^CREATE FUNCTION public.reject_mmi_station_version_mutation/{keep=0} keep' \
  supabase/migrations/20260910000000_mmi_rubric_content_import.sql | "${query[@]}"
awk '
  /^CREATE TABLE public.mmi_admin_change_audit/ { keep=1; stop=");" }
  /^CREATE OR REPLACE FUNCTION public.(require_mmi_admin|build_admin_mmi_station_snapshot|assert_publishable_admin_mmi_station|get_admin_mmi_station|save_admin_mmi_station|set_admin_mmi_station_status)\(/ { keep=1; stop="$function$;" }
  keep { print }
  keep && $0 == stop { keep=0 }
' supabase/migrations/20260910003000_mmi_admin_operations.sql | "${query[@]}"
sed -n '9,23p' supabase/migrations/20260910004000_mmi_admin_workspace_hardening.sql | "${query[@]}"

for migration in supabase/migrations/*_mmi_workbook_*.sql; do
  if [[ -f "$migration" ]]; then "${query[@]}" -f "$migration"; fi
done
"${query[@]}" -f tests/sql/mmi_workbook_import.local.sql
