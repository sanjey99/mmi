-- Production SQL captured on 2026-12-04 for reconciliation with the tracked migrations.
-- Review storage, retention and scoring changes together before using these definitions.

CREATE OR REPLACE FUNCTION public.claim_candidate_mmi_response_scoring(p_user_id uuid, p_session_id uuid, p_prompt_order smallint, p_lease_token uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_session public.candidate_mmi_station_sessions;
  v_response public.candidate_mmi_station_responses;
  v_snapshot public.candidate_mmi_station_prompt_snapshots;
  v_claim public.candidate_mmi_response_scoring_claims;
  v_claim_exists boolean := false;
  v_criteria jsonb;
  v_recent_claim_count integer;
  v_earliest_claim_at timestamptz;
  v_retry_at timestamptz;
  v_retry_after_seconds integer;
  v_limits public.mmi_public_scoring_limits;
  v_day date;
  v_account_attempts integer;
  v_account_responses integer;
  v_global_attempts integer;
  v_active_claims integer;
  v_new_response boolean;
  v_known_cost numeric;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'service role required';
  END IF;
  IF p_user_id IS NULL OR p_session_id IS NULL OR p_prompt_order IS NULL OR p_prompt_order NOT BETWEEN 1 AND 5 OR p_lease_token IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_candidate_mmi_scoring_claim';
  END IF;

  -- One shared lock serializes every candidate paid admission before any
  -- session/response locks. It is released before the provider HTTP request.
  PERFORM pg_advisory_xact_lock(hashtextextended('mmi-public-scoring-admission',0));
  v_now:=clock_timestamp();
  v_day:=(v_now AT TIME ZONE 'UTC')::date;

  SELECT * INTO v_session
  FROM public.candidate_mmi_station_sessions
  WHERE id = p_session_id AND user_id = p_user_id AND abandoned_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'candidate_response_not_found';
  END IF;
  IF v_now < v_session.started_at + interval '660 seconds' THEN
    RETURN jsonb_build_object('status', 'not_ready');
  END IF;

  PERFORM public.catch_up_candidate_mmi_station_responses(p_session_id, v_now);
  IF (SELECT count(*) FROM public.candidate_mmi_station_responses WHERE session_id = p_session_id) <> 5 THEN
    RETURN jsonb_build_object('status', 'not_ready');
  END IF;

  SELECT * INTO v_response
  FROM public.candidate_mmi_station_responses
  WHERE session_id = p_session_id AND prompt_order = p_prompt_order
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'candidate_response_not_found';
  END IF;
  IF v_response.response_state = 'no_response' THEN
    RETURN jsonb_build_object('status', 'no_response');
  END IF;
  IF v_response.scoring_status = 'scored' THEN
    RETURN jsonb_build_object('status', 'scored');
  END IF;

  SELECT * INTO v_snapshot
  FROM public.candidate_mmi_station_prompt_snapshots
  WHERE session_id = p_session_id AND prompt_order = p_prompt_order;
  v_criteria := v_snapshot.rubric_snapshot->'criteria';
  IF NOT FOUND
    OR v_session.scenario_text_snapshot IS NULL
    OR (v_snapshot.scoring_contract_snapshot->>'version') IS DISTINCT FROM '2026-09-10.1'
    OR jsonb_typeof(v_criteria) IS DISTINCT FROM 'array'
    OR jsonb_array_length(v_criteria) < 1 THEN
    RETURN jsonb_build_object('status', 'unavailable');
  END IF;

  SELECT * INTO v_claim
  FROM public.candidate_mmi_response_scoring_claims
  WHERE response_id = v_response.id
  FOR UPDATE;
  v_claim_exists := FOUND;

  -- The privacy cutoff outranks a live paid-scoring lease.
  IF v_response.finalized_at <= v_now - interval '23 hours 30 minutes' THEN
    IF v_response.scoring_status = 'in_progress' THEN
      UPDATE public.candidate_mmi_station_responses
      SET scoring_status = 'failed'
      WHERE id = v_response.id;
    END IF;
    IF v_claim_exists THEN
      UPDATE public.candidate_mmi_response_scoring_claims
      SET lease_expires_at = LEAST(lease_expires_at, v_now),
          last_error_code = 'retention_cutoff',
          updated_at = v_now
      WHERE response_id = v_response.id;
    END IF;
    UPDATE public.candidate_mmi_station_responses
    SET finalized_transcript = NULL,
        transcript_purged_at = v_now,
        scoring_status = 'feedback_unavailable'
    WHERE id = v_response.id
      AND scoring_status IN ('pending', 'failed');
    DELETE FROM public.candidate_mmi_station_response_drafts
    WHERE session_id = p_session_id AND prompt_order = p_prompt_order;
    RETURN jsonb_build_object('status', 'unavailable');
  END IF;

  IF v_claim_exists AND v_claim.lease_expires_at > v_now AND v_response.scoring_status = 'in_progress' THEN
    RETURN jsonb_build_object('status', 'in_progress');
  END IF;
  IF v_response.finalized_transcript IS NULL THEN
    RETURN jsonb_build_object('status', 'unavailable');
  END IF;

  DELETE FROM public.mmi_paid_scoring_claim_attempts
  WHERE response_id = v_response.id
    AND user_id = p_user_id
    AND claimed_at <= v_now - interval '1 hour';

  SELECT count(*)::integer, min(claimed_at)
  INTO v_recent_claim_count, v_earliest_claim_at
  FROM public.mmi_paid_scoring_claim_attempts
  WHERE response_id = v_response.id
    AND user_id = p_user_id;

  IF v_recent_claim_count >= 3 THEN
    v_retry_at := v_earliest_claim_at + interval '1 hour';
    v_retry_after_seconds := GREATEST(
      1,
      CEIL(EXTRACT(epoch FROM (v_retry_at - v_now)))::integer
    );
    RETURN jsonb_build_object(
      'status', 'rate_limited',
      'retryAfterSeconds', v_retry_after_seconds,
      'retryAt', v_retry_at
    );
  END IF;

  SELECT * INTO v_limits FROM public.mmi_public_scoring_limits WHERE singleton FOR SHARE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status','rate_limited','retryAfterSeconds',3600,'retryAt',v_now+interval '1 hour');
  END IF;
  SELECT COALESCE((SELECT attempt_count FROM public.mmi_public_scoring_daily_totals WHERE utc_day=v_day),0)
  INTO v_global_attempts;
  SELECT COALESCE((SELECT attempt_count FROM public.mmi_public_scoring_account_days WHERE user_id=p_user_id AND utc_day=v_day),0),
         COALESCE((SELECT response_count FROM public.mmi_public_scoring_account_days WHERE user_id=p_user_id AND utc_day=v_day),0)
  INTO v_account_attempts,v_account_responses;
  v_new_response:=NOT EXISTS(SELECT 1 FROM public.mmi_public_scoring_response_admissions WHERE response_id=v_response.id AND user_id=p_user_id);
  v_known_cost:=0;
  IF v_limits.daily_known_cost_limit_usd IS NOT NULL THEN
    SELECT COALESCE(sum(estimated_cost),0) INTO v_known_cost FROM public.mmi_ai_usage_events
    WHERE created_at >= v_day::timestamp AT TIME ZONE 'UTC' AND created_at<=v_now;
  END IF;
  v_limits:=public.mmi_billing_scoring_limits(p_user_id,v_now,v_limits);
  IF v_limits.scoring_paused
    OR v_account_attempts>=v_limits.attempts_per_account_day
    OR (v_new_response AND v_account_responses>=v_limits.responses_per_account_day)
    OR v_global_attempts>=v_limits.claims_per_day
    OR (v_limits.daily_known_cost_limit_usd IS NOT NULL AND v_known_cost>=v_limits.daily_known_cost_limit_usd) THEN
    v_retry_at:=(v_day+1)::timestamp AT TIME ZONE 'UTC';
    v_retry_after_seconds:=LEAST(3600,GREATEST(1,CEIL(EXTRACT(epoch FROM v_retry_at-v_now))::integer));
    RETURN jsonb_build_object('status','rate_limited','retryAfterSeconds',v_retry_after_seconds,'retryAt',v_retry_at);
  END IF;
  SELECT count(*)::integer INTO v_active_claims
  FROM public.candidate_mmi_response_scoring_claims claim
  JOIN public.candidate_mmi_station_responses response ON response.id=claim.response_id
  WHERE claim.lease_expires_at>v_now AND response.scoring_status='in_progress';
  IF v_active_claims>=v_limits.concurrent_claims THEN
    RETURN jsonb_build_object('status','rate_limited','retryAfterSeconds',15,'retryAt',v_now+interval '15 seconds');
  END IF;

  INSERT INTO public.mmi_paid_scoring_claim_attempts(
    lease_token, user_id, response_id, claimed_at
  ) VALUES (
    p_lease_token, p_user_id, v_response.id, v_now
  );

  IF v_claim_exists THEN
    UPDATE public.candidate_mmi_response_scoring_claims
    SET lease_token = p_lease_token,
        lease_expires_at = v_now + interval '5 minutes',
        attempt_count = attempt_count + 1,
        last_error_code = NULL,
        updated_at = v_now
    WHERE response_id = v_response.id;
  ELSE
    INSERT INTO public.candidate_mmi_response_scoring_claims(
      response_id,
      lease_token,
      lease_expires_at,
      attempt_count,
      last_error_code,
      updated_at
    ) VALUES (
      v_response.id,
      p_lease_token,
      v_now + interval '5 minutes',
      1,
      NULL,
      v_now
    );
  END IF;

  -- Reservation and lease commit together. Retries of an admitted response
  -- never consume a second distinct-response slot, including across UTC dates;
  -- every newly issued paid lease still consumes account/global attempts.
  IF v_new_response THEN
    INSERT INTO public.mmi_public_scoring_response_admissions(response_id,user_id,first_admitted_at)
    VALUES(v_response.id,p_user_id,v_now);
  END IF;
  INSERT INTO public.mmi_public_scoring_daily_totals(utc_day,attempt_count) VALUES(v_day,1)
  ON CONFLICT(utc_day) DO UPDATE SET attempt_count=public.mmi_public_scoring_daily_totals.attempt_count+1;
  INSERT INTO public.mmi_public_scoring_account_days(user_id,utc_day,response_count,attempt_count)
  VALUES(p_user_id,v_day,CASE WHEN v_new_response THEN 1 ELSE 0 END,1)
  ON CONFLICT(user_id,utc_day) DO UPDATE
  SET response_count=public.mmi_public_scoring_account_days.response_count+EXCLUDED.response_count,
      attempt_count=public.mmi_public_scoring_account_days.attempt_count+1;

  UPDATE public.candidate_mmi_station_responses
  SET scoring_status = 'in_progress'
  WHERE id = v_response.id
    AND scoring_status IN ('pending', 'failed', 'feedback_unavailable');

  RETURN jsonb_build_object(
    'status', 'claimed',
    'responseId', v_response.id,
    'sessionId', p_session_id,
    'promptOrder', p_prompt_order,
    'scenarioText', v_session.scenario_text_snapshot,
    'promptText', v_snapshot.prompt_text,
    'transcript', v_response.finalized_transcript,
    'criteria', v_criteria,
    'scoringContractVersion', '2026-09-10.1'
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_candidate_mmi_scoring_allowance()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_user_id uuid:=auth.uid();
  v_now timestamptz:=clock_timestamp();
  v_day date:=(v_now AT TIME ZONE 'UTC')::date;
  v_limits public.mmi_public_scoring_limits;
  v_responses integer:=0;
  v_attempts integer:=0;
  v_global integer;
  v_active integer;
  v_cost numeric:=0;
  v_available boolean:=false;
  v_paused boolean:=true;
BEGIN
  IF auth.role() IS DISTINCT FROM 'authenticated' OR v_user_id IS NULL
    OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=v_user_id) THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='authenticated account required';
  END IF;
  SELECT * INTO v_limits FROM public.mmi_public_scoring_limits WHERE singleton;
  IF FOUND THEN
    v_limits:=public.mmi_billing_scoring_limits(v_user_id,v_now,v_limits);
    SELECT GREATEST(0,v_limits.responses_per_account_day-COALESCE((SELECT response_count FROM public.mmi_public_scoring_account_days WHERE user_id=v_user_id AND utc_day=v_day),0)),
      GREATEST(0,v_limits.attempts_per_account_day-COALESCE((SELECT attempt_count FROM public.mmi_public_scoring_account_days WHERE user_id=v_user_id AND utc_day=v_day),0))
    INTO v_responses,v_attempts;
    SELECT COALESCE((SELECT attempt_count FROM public.mmi_public_scoring_daily_totals WHERE utc_day=v_day),0) INTO v_global;
    SELECT count(*)::integer INTO v_active FROM public.candidate_mmi_response_scoring_claims claim
      JOIN public.candidate_mmi_station_responses response ON response.id=claim.response_id
      WHERE claim.lease_expires_at>v_now AND response.scoring_status='in_progress';
    IF v_limits.daily_known_cost_limit_usd IS NOT NULL THEN
      SELECT COALESCE(sum(estimated_cost),0) INTO v_cost FROM public.mmi_ai_usage_events
      WHERE created_at>=v_day::timestamp AT TIME ZONE 'UTC' AND created_at<=v_now;
    END IF;
    IF v_limits.responses_per_account_day=2147483647 THEN
      -- For unlimited members report the remaining shared provider capacity.
      v_responses:=GREATEST(0,v_limits.claims_per_day-v_global);
      v_attempts:=v_responses;
    END IF;
    v_paused:=v_limits.scoring_paused;
    v_available:=NOT v_paused AND v_global<v_limits.claims_per_day AND v_active<v_limits.concurrent_claims
      AND (v_limits.daily_known_cost_limit_usd IS NULL OR v_cost<v_limits.daily_known_cost_limit_usd);
  END IF;
  -- Advisory snapshot only; admission is still rechecked atomically at claim.
  RETURN jsonb_build_object('checkedAt',v_now,'resetsAt',(v_day+1)::timestamp AT TIME ZONE 'UTC',
    'responsesRemaining',v_responses,'attemptsRemaining',v_attempts,
    'stationAllowanceRemaining',v_responses/5,'scoringPaused',v_paused,'globalCapacityAvailable',v_available);
END;
$function$;

CREATE OR REPLACE FUNCTION public.start_candidate_mmi_station_session(p_scope text DEFAULT 'all'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user_id uuid := auth.uid(); v_session_id uuid; v_active_scope text; v_station_id text; v_target text;
  v_now timestamptz := clock_timestamp(); v_version integer; v_content jsonb; v_prompt jsonb; v_count integer := 0; v_content_valid boolean;
  v_limits public.mmi_station_start_limits; v_day_start timestamptz; v_day_end timestamptz;
  v_daily_starts bigint; v_recent_starts bigint; v_plan text;
BEGIN
  IF v_user_id IS NULL OR auth.role() IS DISTINCT FROM 'authenticated' THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='authentication required'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=v_user_id) THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='profile required'; END IF;
  IF p_scope IS NULL OR p_scope NOT IN ('target','all') THEN RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid_candidate_mmi_practice_scope'; END IF;
  SELECT public.canonical_mmi_university_tag(university_target) INTO v_target FROM public.profiles WHERE id=v_user_id;
  IF p_scope='target' AND v_target IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='candidate_university_target_required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext(v_user_id::text));
  v_now:=clock_timestamp();
  SELECT id, practice_scope INTO v_session_id, v_active_scope FROM public.candidate_mmi_station_sessions
  WHERE user_id=v_user_id AND abandoned_at IS NULL AND v_now<started_at+interval '660 seconds'
  ORDER BY started_at DESC LIMIT 1 FOR UPDATE;
  IF v_session_id IS NOT NULL THEN
    IF v_active_scope IS DISTINCT FROM p_scope THEN
      RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='candidate_mmi_active_session_scope_mismatch';
    END IF;
    RETURN public.get_candidate_mmi_station_session(v_session_id);
  END IF;
  -- Reuse remains free, including during a pause. Admission bounds are private,
  -- immutable accounting metadata; started_at remains the mutable phase clock.
  -- Legacy uncertainty is charged to each window that it could overlap.
  SELECT * INTO v_limits FROM public.mmi_station_start_limits WHERE singleton FOR SHARE;
  IF NOT FOUND OR v_limits.creation_paused THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='candidate_mmi_start_rate_limited';
  END IF;
  v_plan:=public.mmi_billing_plan(v_user_id,v_now);
  IF v_plan IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='candidate_mmi_subscription_required';
  END IF;
  v_day_start:=date_trunc('day',v_now AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_day_end:=v_day_start+interval '24 hours';
  SELECT count(*) INTO v_daily_starts FROM public.candidate_mmi_station_sessions
  WHERE user_id=v_user_id AND admission_earliest_at<v_day_end AND admission_latest_at>=v_day_start;
  SELECT count(*) INTO v_recent_starts FROM public.candidate_mmi_station_sessions
  WHERE user_id=v_user_id AND admission_latest_at>v_now-interval '60 seconds' AND admission_earliest_at<=v_now;
  IF (v_plan<>'unlimited' AND v_daily_starts>=CASE v_plan
      WHEN 'starter' THEN 3 WHEN 'plus' THEN 6 ELSE v_limits.starts_per_utc_day END)
    OR v_recent_starts>=v_limits.starts_per_rolling_minute THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='candidate_mmi_start_rate_limited';
  END IF;
  SELECT station.station_id INTO v_station_id FROM public.mmi_stations AS station
  LEFT JOIN public.candidate_mmi_station_sessions AS previous ON previous.user_id=v_user_id AND previous.station_id=station.station_id
  WHERE public.is_complete_published_mmi_station(station.station_id)
    AND (p_scope='all' OR v_target=ANY(station.uni_tags) OR 'all'=ANY(station.uni_tags))
  GROUP BY station.station_id
  ORDER BY CASE WHEN max(previous.started_at) IS NULL THEN 0 ELSE 1 END, max(previous.started_at) ASC NULLS FIRST, station.station_id LIMIT 1;
  IF v_station_id IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='candidate_mmi_station_unavailable'; END IF;
  SELECT version, content_snapshot INTO v_version, v_content FROM public.mmi_station_versions
  WHERE station_id=v_station_id ORDER BY version DESC LIMIT 1 FOR KEY SHARE;
  IF v_content IS NULL OR jsonb_typeof(v_content->'questions') <> 'array' OR jsonb_array_length(v_content->'questions') <> 5
    OR jsonb_typeof(v_content->'scenarioText') <> 'string' OR v_content->>'stationId' IS DISTINCT FROM v_station_id THEN RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='candidate_mmi_station_version_unavailable'; END IF;
  SELECT count(*)=5 AND count(DISTINCT (prompt.value->>'orderNum'))=5
    AND min((prompt.value->>'orderNum')::integer)=1 AND max((prompt.value->>'orderNum')::integer)=5
    AND bool_and(jsonb_typeof(prompt.value->'subQuestionId')='string' AND jsonb_typeof(prompt.value->'questionText')='string'
      AND jsonb_typeof(prompt.value->'criteria')='array' AND jsonb_array_length(prompt.value->'criteria')>0)
  INTO v_content_valid FROM jsonb_array_elements(v_content->'questions') AS prompt(value);
  IF NOT COALESCE(v_content_valid,false) THEN RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='candidate_mmi_station_version_invalid'; END IF;
  INSERT INTO public.candidate_mmi_station_sessions(user_id,station_id,started_at,admission_earliest_at,admission_latest_at,practice_scope,target_university_snapshot,scenario_text_snapshot,station_version_snapshot)
  VALUES(v_user_id,v_station_id,v_now,v_now,v_now,p_scope,CASE WHEN p_scope='target' THEN v_target END,v_content->>'scenarioText',v_version)
  RETURNING id INTO v_session_id;
  FOR v_prompt IN SELECT value FROM jsonb_array_elements(v_content->'questions') LOOP
    v_count:=v_count+1;
    IF jsonb_typeof(v_prompt->'criteria') <> 'array' OR jsonb_array_length(v_prompt->'criteria') < 1 THEN RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='candidate_mmi_station_version_rubric_missing'; END IF;
    INSERT INTO public.candidate_mmi_station_prompt_snapshots(session_id,prompt_order,sub_question_id,prompt_text,rubric_snapshot,scoring_contract_snapshot)
    VALUES(v_session_id,(v_prompt->>'orderNum')::smallint,v_prompt->>'subQuestionId',v_prompt->>'questionText',
      jsonb_build_object('version',1,'criteria',(SELECT jsonb_agg(jsonb_build_object('criterionId',criterion.value->>'criterionId','bulletText',criterion.value->>'bulletText','domain',criterion.value->'domain') ORDER BY criterion.ordinality) FROM jsonb_array_elements(v_prompt->'criteria') WITH ORDINALITY AS criterion(value,ordinality))),
      jsonb_build_object('version','2026-09-10.1'));
  END LOOP;
  IF v_count<>5 THEN RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='candidate_prompt_snapshot_count_mismatch'; END IF;
  RETURN public.get_candidate_mmi_station_session(v_session_id);
END;
$function$;
