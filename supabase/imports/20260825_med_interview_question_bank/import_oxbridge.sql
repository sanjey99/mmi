BEGIN;
SET LOCAL lock_timeout = '5s';

DO $import$
DECLARE
  v_source constant text := 'med_interview_question_bank';
  v_workbook constant text := 'WORKBOOK_SHA256';
  v_artifact constant text := 'PAYLOAD_SHA256';
  v_status constant text := 'IMPORT_STATUS';
  v_stations jsonb := -- WORKBOOK_PAYLOAD --
    ::jsonb;
  v_existing integer;
  v_station_id text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('mmi-171-through-200-workbook-import'));
  SELECT count(*) INTO v_existing FROM public.mmi_stations
    WHERE station_id BETWEEN 'MMI_171' AND 'MMI_200';

  IF v_existing = 0 THEN
    INSERT INTO public.mmi_stations (
      station_id, category, topic, difficulty, uni_tags, prep_time_sec, status,
      scenario_text, source_namespace, source_manifest_sha256, source_artifact_sha256
    )
    SELECT station.station_id, station.category, station.topic,
      station.difficulty::public.question_difficulty, station.uni_tags, 60,
      v_status, station.scenario_text, v_source, v_workbook, v_artifact
    FROM jsonb_to_recordset(v_stations) AS station(
      station_id text, category text, topic text, difficulty text, uni_tags text[], scenario_text text
    );

    INSERT INTO public.mmi_sub_questions (
      sub_q_id, station_id, order_num, question_text, time_limit_sec,
      source_time_limit_sec, source_namespace, source_manifest_sha256, source_artifact_sha256
    )
    SELECT prompt.sub_q_id, station.station_id, prompt.order_num, prompt.question_text,
      120, 180, v_source, v_workbook, v_artifact
    FROM jsonb_to_recordset(v_stations) AS station(station_id text, questions jsonb)
    CROSS JOIN LATERAL jsonb_to_recordset(station.questions) AS prompt(
      sub_q_id text, order_num integer, question_text text
    );

    INSERT INTO public.mmi_marking_criteria (
      criterion_id, sub_q_id, order_num, bullet_text, source_weight, domain,
      source_namespace, source_manifest_sha256
    )
    SELECT rubric.criterion_id, prompt.sub_q_id, rubric.order_num, rubric.bullet_text,
      rubric.source_weight, rubric.domain, v_source, v_workbook
    FROM jsonb_to_recordset(v_stations) AS station(questions jsonb)
    CROSS JOIN LATERAL jsonb_to_recordset(station.questions) AS prompt(sub_q_id text, criteria jsonb)
    CROSS JOIN LATERAL jsonb_to_recordset(prompt.criteria) AS rubric(
      criterion_id text, order_num integer, bullet_text text, source_weight integer, domain text
    );

    FOR v_station_id IN
      SELECT station_id FROM public.mmi_stations WHERE source_artifact_sha256 = v_artifact
    LOOP
      PERFORM public.assert_publishable_admin_mmi_station(v_station_id);
      INSERT INTO public.mmi_station_versions (station_id, version, content_snapshot)
      VALUES (v_station_id, 1, public.build_admin_mmi_station_snapshot(v_station_id, 1));
    END LOOP;
  ELSIF v_existing <> 30 OR EXISTS (
    SELECT 1 FROM public.mmi_stations
    WHERE station_id BETWEEN 'MMI_171' AND 'MMI_200'
      AND (source_namespace, source_manifest_sha256, source_artifact_sha256, status)
        IS DISTINCT FROM (v_source, v_workbook, v_artifact, v_status)
  ) THEN
    RAISE EXCEPTION 'This station range already contains different content or publication state';
  END IF;

  IF (SELECT count(*) FROM public.mmi_stations WHERE source_artifact_sha256 = v_artifact) <> 30
    OR (SELECT count(*) FROM public.mmi_sub_questions WHERE source_artifact_sha256 = v_artifact) <> 150
    OR (SELECT count(*) FROM public.mmi_marking_criteria WHERE source_manifest_sha256 = v_workbook) <> 600
    OR (SELECT count(*) FROM public.mmi_station_versions AS version
        JOIN public.mmi_stations AS station USING (station_id)
        WHERE station.source_artifact_sha256 = v_artifact AND version.version = 1) <> 30 THEN
    RAISE EXCEPTION 'Workbook batch counts do not match the verified source';
  END IF;
END;
$import$;

COMMIT;
