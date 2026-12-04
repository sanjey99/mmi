-- Consumer-launch scoring safeguards: configuration must be billable before a
-- paid admission remains counted, and the retired Anthropic default cannot be
-- reintroduced through the administrator RPC.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';

DO $prerequisites$
BEGIN
  IF to_regprocedure('public.claim_candidate_mmi_response_scoring(uuid,uuid,smallint,uuid)') IS NULL
    OR to_regprocedure('public.fail_candidate_mmi_response_scoring(uuid,uuid,uuid,text,jsonb)') IS NULL
    OR to_regclass('public.mmi_public_scoring_daily_totals') IS NULL
    OR to_regclass('public.mmi_public_scoring_account_days') IS NULL
    OR to_regclass('public.mmi_public_scoring_response_admissions') IS NULL
    OR to_regclass('public.mmi_paid_scoring_claim_attempts') IS NULL THEN
    RAISE EXCEPTION 'Scoring configuration hardening prerequisites missing';
  END IF;
END;
$prerequisites$;

-- The old default is retired. Existing explicit choices are kept, except for
-- this exact unsafe fallback which is upgraded without touching credentials.
UPDATE public.app_config
SET value='claude-haiku-4-5-20251001', updated_at=clock_timestamp()
WHERE key='ai_model' AND btrim(value)='claude-3-5-haiku-20241022';

CREATE OR REPLACE FUNCTION public.get_candidate_mmi_response_scoring_status(p_user_id uuid,p_session_id uuid,p_prompt_order smallint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $function$
DECLARE v_now timestamptz:=clock_timestamp(); v_session public.candidate_mmi_station_sessions; v_response public.candidate_mmi_station_responses; v_snapshot public.candidate_mmi_station_prompt_snapshots;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='service role required'; END IF;
  SELECT * INTO v_session FROM public.candidate_mmi_station_sessions WHERE id=p_session_id AND user_id=p_user_id AND abandoned_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002',MESSAGE='candidate_response_not_found'; END IF;
  IF v_now<v_session.started_at+interval '660 seconds' THEN RETURN jsonb_build_object('status','not_ready'); END IF;
  SELECT * INTO v_response FROM public.candidate_mmi_station_responses WHERE session_id=p_session_id AND prompt_order=p_prompt_order;
  IF NOT FOUND THEN RETURN jsonb_build_object('status','not_ready'); END IF;
  IF v_response.response_state='no_response' THEN RETURN jsonb_build_object('status','no_response'); END IF;
  IF v_response.scoring_status='scored' THEN RETURN jsonb_build_object('status','scored'); END IF;
  SELECT * INTO v_snapshot FROM public.candidate_mmi_station_prompt_snapshots WHERE session_id=p_session_id AND prompt_order=p_prompt_order;
  IF NOT FOUND OR v_response.finalized_transcript IS NULL OR v_response.finalized_at<=v_now-interval '23 hours 30 minutes' THEN RETURN jsonb_build_object('status','unavailable'); END IF;
  IF EXISTS(SELECT 1 FROM public.candidate_mmi_response_scoring_claims WHERE response_id=v_response.id AND lease_expires_at>v_now AND v_response.scoring_status='in_progress') THEN RETURN jsonb_build_object('status','in_progress'); END IF;
  RETURN jsonb_build_object('status','ready');
END;
$function$;
REVOKE ALL ON FUNCTION public.get_candidate_mmi_response_scoring_status(uuid,uuid,smallint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.get_candidate_mmi_response_scoring_status(uuid,uuid,smallint) TO service_role;

CREATE OR REPLACE FUNCTION public.save_admin_ai_config(
  p_provider text,p_model text,p_base_url text,p_input_rate numeric,p_cached_input_rate numeric,p_output_rate numeric
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $function$
DECLARE v_admin_id uuid; v_old jsonb; v_audit_id uuid; v_base_url text:=NULLIF(btrim(p_base_url),'');
BEGIN
  v_admin_id:=public.require_mmi_admin();
  IF p_provider NOT IN ('anthropic','openai','openai_compatible') OR p_model IS NULL
    OR char_length(btrim(p_model)) NOT BETWEEN 1 AND 200 OR btrim(p_model)='claude-3-5-haiku-20241022'
    OR p_input_rate IS NULL OR p_input_rate<=0 OR p_input_rate>99999999.999999 OR scale(p_input_rate)>6
    OR p_cached_input_rate IS NULL OR p_cached_input_rate<0 OR p_cached_input_rate>99999999.999999 OR scale(p_cached_input_rate)>6
    OR p_output_rate IS NULL OR p_output_rate<=0 OR p_output_rate>99999999.999999 OR scale(p_output_rate)>6
    OR (p_provider<>'openai_compatible' AND v_base_url IS NOT NULL)
    OR (p_provider='openai_compatible' AND (v_base_url IS NULL OR char_length(v_base_url)>2000 OR v_base_url !~ '^https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?(?:/[^[:space:]]*)?$' OR v_base_url~'@' OR v_base_url~*'^https://(?:localhost|0\.0\.0\.0|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)')) THEN
    RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='invalid_admin_ai_config';
  END IF;
  SELECT jsonb_build_object('provider',max(value) FILTER(WHERE key='ai_provider'),'model',max(value) FILTER(WHERE key='ai_model'),'baseUrl',max(value) FILTER(WHERE key='ai_base_url'),'inputRatePerMillion',COALESCE(max(value) FILTER(WHERE key='ai_input_rate_per_million'),'0')::numeric,'cachedInputRatePerMillion',COALESCE(max(value) FILTER(WHERE key='ai_cached_input_rate_per_million'),'0')::numeric,'outputRatePerMillion',COALESCE(max(value) FILTER(WHERE key='ai_output_rate_per_million'),'0')::numeric) INTO v_old FROM public.app_config WHERE key IN ('ai_provider','ai_model','ai_base_url','ai_input_rate_per_million','ai_cached_input_rate_per_million','ai_output_rate_per_million');
  INSERT INTO public.app_config(key,value,updated_at) VALUES ('ai_provider',p_provider,clock_timestamp()),('ai_model',btrim(p_model),clock_timestamp()),('ai_base_url',v_base_url,clock_timestamp()),('ai_input_rate_per_million',p_input_rate::text,clock_timestamp()),('ai_cached_input_rate_per_million',p_cached_input_rate::text,clock_timestamp()),('ai_output_rate_per_million',p_output_rate::text,clock_timestamp()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=EXCLUDED.updated_at;
  INSERT INTO public.mmi_admin_change_audit(admin_user_id,action,target_type,target_id,metadata) VALUES(v_admin_id,'ai_config_saved','ai_config','ai_config',jsonb_build_object('old',v_old,'new',jsonb_build_object('provider',p_provider,'model',btrim(p_model),'baseUrl',v_base_url,'inputRatePerMillion',p_input_rate,'cachedInputRatePerMillion',p_cached_input_rate,'outputRatePerMillion',p_output_rate))) RETURNING id INTO v_audit_id;
  RETURN jsonb_build_object('ok',true,'auditId',v_audit_id,'targetId','ai_config','version',NULL);
END;
$function$;
REVOKE ALL ON FUNCTION public.save_admin_ai_config(text,text,text,numeric,numeric,numeric) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.save_admin_ai_config(text,text,text,numeric,numeric,numeric) TO authenticated;

-- Keep operations health aligned with paid-score admission. Rebuild the
-- installed dashboard body from its reviewed definition so grants and its
-- deliberately narrow response contract remain unchanged.
DO $monitoring$
DECLARE
  v_definition text := pg_get_functiondef('public.get_mmi_operations_dashboard(boolean)'::regprocedure);
  v_old_model constant text := $expr$btrim(COALESCE((SELECT NULLIF(value,'') FROM config WHERE key='ai_model'),'claude-3-5-haiku-20241022'))<>''$expr$;
  v_new_model constant text := $expr$btrim(COALESCE((SELECT NULLIF(value,'') FROM config WHERE key='ai_model'),'claude-haiku-4-5-20251001')) NOT IN ('','claude-3-5-haiku-20241022')$expr$;
  v_old_rates constant text := 'value::numeric BETWEEN 0 AND 99999999.999999';
  v_new_rates constant text := $expr$value::numeric BETWEEN (CASE key WHEN 'ai_cached_input_rate_per_million' THEN 0 ELSE 0.000001 END) AND 99999999.999999$expr$;
BEGIN
  IF strpos(v_definition, v_new_model)>0 AND strpos(v_definition, v_new_rates)>0 THEN RETURN; END IF;
  IF strpos(v_definition, v_old_model)=0 OR strpos(v_definition, v_old_rates)=0 THEN
    RAISE EXCEPTION 'Operations dashboard definition differs from reviewed configuration predicate';
  END IF;
  EXECUTE replace(replace(v_definition, v_old_model, v_new_model), v_old_rates, v_new_rates);
END;
$monitoring$;

COMMIT;
