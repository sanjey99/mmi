BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.mmi_sub_questions
  DROP CONSTRAINT mmi_sub_questions_source_time_limit_sec_check,
  ADD CONSTRAINT mmi_sub_questions_source_time_limit_sec_check
    CHECK (source_time_limit_sec IN (90, 120, 180));

ALTER TABLE public.candidate_mmi_station_sessions
  ADD COLUMN practice_category text,
  ADD CONSTRAINT candidate_mmi_practice_category_valid CHECK (
    practice_category IS NULL OR (
      practice_scope IS NOT DISTINCT FROM 'all'
      AND practice_category = lower(btrim(practice_category))
      AND char_length(practice_category) BETWEEN 1 AND 100
      AND practice_category !~ '[[:cntrl:]]'
    )
  );

CREATE FUNCTION public.prevent_candidate_mmi_practice_category_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $function$
BEGIN
  IF NEW.practice_category IS DISTINCT FROM OLD.practice_category THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'immutable_candidate_mmi_practice_category';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.prevent_candidate_mmi_practice_category_mutation()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER candidate_mmi_practice_category_immutable
  BEFORE UPDATE OF practice_category ON public.candidate_mmi_station_sessions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_candidate_mmi_practice_category_mutation();

CREATE FUNCTION public.get_candidate_mmi_practice_options_v2()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $function$
DECLARE
  v_options jsonb;
  v_categories jsonb;
BEGIN
  -- The previous RPC authorizes the caller and supplies the existing university pools.
  v_options := public.get_candidate_mmi_practice_options();
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', category.id, 'count', category.total)
    ORDER BY category.id), '[]'::jsonb)
  INTO v_categories
  FROM (
    SELECT lower(btrim(station.category)) AS id, count(*) AS total
    FROM public.mmi_stations AS station
    WHERE public.is_complete_published_mmi_station(station.station_id)
      AND char_length(btrim(station.category)) BETWEEN 1 AND 100
      AND btrim(station.category) !~ '[[:cntrl:]]'
      AND EXISTS (
        SELECT 1 FROM public.mmi_station_versions AS version WHERE version.station_id = station.station_id
      )
    GROUP BY lower(btrim(station.category))
  ) AS category;
  RETURN v_options || jsonb_build_object('categories', v_categories);
END;
$function$;

REVOKE ALL ON FUNCTION public.get_candidate_mmi_practice_options_v2()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_candidate_mmi_practice_options_v2() TO authenticated;

-- Hosted billing and the clean migration chain have distinct reviewed admission
-- bodies. Extend their common selection clauses in place, preserving the active
-- environment's subscription checks, limits, function identity and grants.
DO $migration$
DECLARE
  v_start regprocedure := 'public.start_candidate_mmi_station_session(text)'::regprocedure;
  v_body_hash text;
  v_definition text;
  v_before text;
  v_after text;
  v_replacements text[][] := ARRAY[
    ARRAY[
      'v_target text;',
      'v_target text; v_category text; v_active_category text;'
    ],
    ARRAY[
      $old$  IF p_scope IS NULL OR p_scope NOT IN ('target','all') THEN RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid_candidate_mmi_practice_scope'; END IF;$old$,
      $new$  IF left(p_scope, 9) = 'category:' THEN
    v_category := substr(p_scope, 10);
    IF v_category <> lower(btrim(v_category)) OR char_length(v_category) NOT BETWEEN 1 AND 100
      OR v_category ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid_candidate_mmi_practice_scope';
    END IF;
    p_scope := 'all';
  END IF;
  IF p_scope IS NULL OR p_scope NOT IN ('target','all') THEN RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid_candidate_mmi_practice_scope'; END IF;$new$
    ],
    ARRAY[
      'SELECT id, practice_scope INTO v_session_id, v_active_scope',
      'SELECT id, practice_scope, practice_category INTO v_session_id, v_active_scope, v_active_category'
    ],
    ARRAY[
      'IF v_active_scope IS DISTINCT FROM p_scope THEN',
      'IF v_active_scope IS DISTINCT FROM p_scope OR v_active_category IS DISTINCT FROM v_category THEN'
    ],
    ARRAY[
      $old$    AND (p_scope='all' OR v_target=ANY(station.uni_tags) OR 'all'=ANY(station.uni_tags))$old$,
      $new$    AND (p_scope='all' OR v_target=ANY(station.uni_tags) OR 'all'=ANY(station.uni_tags))
    AND (v_category IS NULL OR (
      lower(btrim(station.category)) = v_category
      AND EXISTS (
        SELECT 1 FROM public.mmi_station_versions AS version WHERE version.station_id = station.station_id
      )
    ))$new$
    ],
    ARRAY[
      'practice_scope,target_university_snapshot,scenario_text_snapshot,station_version_snapshot)',
      'practice_scope,practice_category,target_university_snapshot,scenario_text_snapshot,station_version_snapshot)'
    ],
    ARRAY[
      $old$v_now,v_now,v_now,p_scope,CASE WHEN p_scope='target'$old$,
      $new$v_now,v_now,v_now,p_scope,v_category,CASE WHEN p_scope='target'$new$
    ]
  ];
  v_pair text[];
BEGIN
  SELECT md5(prosrc), pg_get_functiondef(oid) INTO STRICT v_body_hash, v_definition
    FROM pg_proc WHERE oid = v_start;
  IF v_body_hash NOT IN ('34e2185693365a34dd669328364dcf96', 'ea741f7000c2b4a1b6987fa29eed62b7') THEN
    RAISE EXCEPTION 'Unexpected station admission function body';
  END IF;
  FOREACH v_pair SLICE 1 IN ARRAY v_replacements LOOP
    v_before := v_pair[1];
    v_after := v_pair[2];
    IF (length(v_definition) - length(replace(v_definition, v_before, ''))) <> length(v_before) THEN
      RAISE EXCEPTION 'Station admission clause differs from the reviewed definition';
    END IF;
    v_definition := replace(v_definition, v_before, v_after);
  END LOOP;
  EXECUTE v_definition;
END;
$migration$;

COMMIT;
