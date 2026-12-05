-- Change only the reviewed admission clauses. Keep existing owners, grants,
-- locking, retry logic and immutable station accounting.
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';

CREATE FUNCTION public.mmi_billing_scoring_limits(p_user uuid,p_now timestamptz,p_limits public.mmi_public_scoring_limits)
RETURNS public.mmi_public_scoring_limits LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $fn$
DECLARE v_plan text:=public.mmi_billing_plan(p_user,p_now);
BEGIN
  IF v_plan='beta' THEN RETURN p_limits; END IF;
  p_limits.responses_per_account_day:=CASE v_plan
    WHEN 'starter' THEN 15 WHEN 'plus' THEN 30 WHEN 'unlimited' THEN 2147483647 ELSE 0 END;
  p_limits.attempts_per_account_day:=CASE v_plan
    WHEN 'starter' THEN 30 WHEN 'plus' THEN 60 WHEN 'unlimited' THEN 2147483647 ELSE 0 END;
  RETURN p_limits;
END;
$fn$;
REVOKE ALL ON FUNCTION public.mmi_billing_scoring_limits(uuid,timestamptz,public.mmi_public_scoring_limits)
  FROM PUBLIC,anon,authenticated,service_role;

DO $migration$
DECLARE v_definition text;
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.start_candidate_mmi_station_session(text)'::regprocedure)
    IS DISTINCT FROM '34e2185693365a34dd669328364dcf96' THEN
    RAISE EXCEPTION 'start_candidate_mmi_station_session differs from reviewed baseline';
  END IF;
  v_definition:=pg_get_functiondef('public.start_candidate_mmi_station_session(text)'::regprocedure);
  v_definition:=replace(v_definition,$old$  v_daily_starts bigint; v_recent_starts bigint;$old$,$new$  v_daily_starts bigint; v_recent_starts bigint; v_plan text;$new$);
  v_definition:=replace(v_definition,$old$  v_day_start:=date_trunc('day',v_now AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';$old$,$new$  v_plan:=public.mmi_billing_plan(v_user_id,v_now);
  IF v_plan IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='candidate_mmi_subscription_required';
  END IF;
  v_day_start:=date_trunc('day',v_now AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';$new$);
  v_definition:=replace(v_definition,$old$  IF v_daily_starts>=v_limits.starts_per_utc_day OR v_recent_starts>=v_limits.starts_per_rolling_minute THEN$old$,$new$  IF (v_plan<>'unlimited' AND v_daily_starts>=CASE v_plan
      WHEN 'starter' THEN 3 WHEN 'plus' THEN 6 ELSE v_limits.starts_per_utc_day END)
    OR v_recent_starts>=v_limits.starts_per_rolling_minute THEN$new$);
  EXECUTE v_definition;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.start_candidate_mmi_station_session(text)'::regprocedure)
    IS DISTINCT FROM 'ea741f7000c2b4a1b6987fa29eed62b7' THEN
    RAISE EXCEPTION 'start_candidate_mmi_station_session changed unexpectedly';
  END IF;

  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.claim_candidate_mmi_response_scoring(uuid,uuid,smallint,uuid)'::regprocedure)
    IS DISTINCT FROM '5e5f6b96c4dacba96a7d5f981a4daddb' THEN
    RAISE EXCEPTION 'claim_candidate_mmi_response_scoring differs from reviewed baseline';
  END IF;
  v_definition:=pg_get_functiondef('public.claim_candidate_mmi_response_scoring(uuid,uuid,smallint,uuid)'::regprocedure);
  v_definition:=replace(v_definition,$old$  IF v_limits.scoring_paused
$old$,$new$  v_limits:=public.mmi_billing_scoring_limits(p_user_id,v_now,v_limits);
  IF v_limits.scoring_paused
$new$);
  EXECUTE v_definition;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.claim_candidate_mmi_response_scoring(uuid,uuid,smallint,uuid)'::regprocedure)
    IS DISTINCT FROM 'fe3f147139c723cf519676c58b608100' THEN
    RAISE EXCEPTION 'claim_candidate_mmi_response_scoring changed unexpectedly';
  END IF;

  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.get_candidate_mmi_scoring_allowance()'::regprocedure)
    IS DISTINCT FROM '209c85b1c4bb5a462af4cd5c418b794f' THEN
    RAISE EXCEPTION 'get_candidate_mmi_scoring_allowance differs from reviewed baseline';
  END IF;
  v_definition:=pg_get_functiondef('public.get_candidate_mmi_scoring_allowance()'::regprocedure);
  v_definition:=replace(v_definition,$old$  IF FOUND THEN
$old$,$new$  IF FOUND THEN
    v_limits:=public.mmi_billing_scoring_limits(v_user_id,v_now,v_limits);
$new$);
  v_definition:=replace(v_definition,$old$    v_paused:=v_limits.scoring_paused;$old$,$new$    IF v_limits.responses_per_account_day=2147483647 THEN
      -- For unlimited members report the remaining shared provider capacity.
      v_responses:=GREATEST(0,v_limits.claims_per_day-v_global);
      v_attempts:=v_responses;
    END IF;
    v_paused:=v_limits.scoring_paused;$new$);
  EXECUTE v_definition;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.get_candidate_mmi_scoring_allowance()'::regprocedure)
    IS DISTINCT FROM 'f3be1e28a9e44989254e59f56f31f639' THEN
    RAISE EXCEPTION 'get_candidate_mmi_scoring_allowance changed unexpectedly';
  END IF;

END;
$migration$;