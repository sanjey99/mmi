\set ON_ERROR_STOP on
SET request.jwt.claim.role = 'authenticated';
SET request.jwt.claim.sub = '00000000-0000-4000-8000-000000000002';

CREATE FUNCTION pg_temp.check_workbook(ok boolean, message text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION '%', message; END IF; END;
$$;

INSERT INTO public.profiles(id,is_admin) VALUES
  ('00000000-0000-4000-8000-000000000001',true),
  ('00000000-0000-4000-8000-000000000002',false),
  ('00000000-0000-4000-8000-000000000003',false);

SELECT pg_temp.check_workbook(NOT public.get_mmi_workbook_access(), 'content role is required');
INSERT INTO public.mmi_workbook_editors(user_id) VALUES ('00000000-0000-4000-8000-000000000002');
SELECT pg_temp.check_workbook(public.get_mmi_workbook_access(), 'content editor can use workbook');
SELECT pg_temp.check_workbook(NOT has_table_privilege('authenticated','public.mmi_workbook_batches','select'), 'batches are private');
SELECT pg_temp.check_workbook(NOT has_function_privilege('authenticated','public.mmi_workbook_write_station(jsonb,integer)','execute'), 'internal writer is private');
SELECT pg_temp.check_workbook(NOT has_function_privilege('anon','public.preview_mmi_workbook(jsonb)','execute'), 'anon cannot call preview');
SELECT pg_temp.check_workbook(NOT has_function_privilege('authenticated','public.mmi_workbook_plan(jsonb)','execute'), 'plan contents are private');

SET ROLE authenticated;
SELECT pg_temp.check_workbook(public.get_mmi_workbook_access(), 'a content editor can enter through the public API');
DO $$
BEGIN
  PERFORM public.require_mmi_admin();
  RAISE EXCEPTION 'workbook role inherited admin access';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END;
$$;
RESET ROLE;

CREATE FUNCTION pg_temp.station(id text, scenario text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('stationId',id,'expectedVersion',NULL,'category','ethics','topic','Autonomy',
    'difficulty','intermediate','universityTags','["nus"]'::jsonb,'prepTimeSec',60,'imageUrl',NULL,'scenarioText',scenario,
    'questions',(SELECT jsonb_agg(jsonb_build_object('subQuestionId',id||'-q'||n,'order',n,'questionText','Question '||n,
      'timeLimitSec',120,'modelAnswerCached',NULL,'criteria',jsonb_build_array(
      jsonb_build_object('criterionId',id||'-c'||n,'order',1,'bulletText','Criterion','sourceWeight',1,'domain',NULL),
      jsonb_build_object('criterionId',id||'-extra'||n,'order',2,'bulletText','Additional criterion','sourceWeight',1,'domain',NULL)
      ))) FROM generate_series(1,5) AS n));
$$;

CREATE FUNCTION pg_temp.operation(station jsonb, operation text DEFAULT 'upsert', removed jsonb DEFAULT '[]') RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('station',station,'action',operation,'removeQuestionIds',removed,'sourceRow',3);
$$;

DO $$
DECLARE
  original jsonb := pg_temp.station('MMI_001','Original scenario');
  other_station jsonb := pg_temp.station('MMI_002','Another station');
  worksheet jsonb := jsonb_build_array(pg_temp.operation(original),pg_temp.operation(other_station));
  preview jsonb;
  draft jsonb;
  request_id uuid := '00000000-0000-4000-8000-000000000004';
  first_version integer;
  replacement jsonb;
  pending_id uuid;
BEGIN
  preview := public.preview_mmi_workbook(worksheet);
  PERFORM pg_temp.check_workbook(preview->0->>'change' = 'new' AND preview->1->>'change' = 'new','classifies new stations');
  draft := public.save_mmi_workbook_draft(worksheet,preview,'Original.xlsx',request_id);
  PERFORM pg_temp.check_workbook(draft->>'status'='draft','creates saved batch');
  PERFORM pg_temp.check_workbook(NOT EXISTS (SELECT 1 FROM public.mmi_stations),'saving drafts cannot change the bank');
  PERFORM pg_temp.check_workbook(public.save_mmi_workbook_draft(worksheet,preview,'Original.xlsx',request_id)->>'id'=draft->>'id','save retries return the earlier batch');
  PERFORM public.publish_mmi_workbook_batch((draft->>'id')::uuid);
  PERFORM pg_temp.check_workbook((SELECT count(*)=2 FROM public.mmi_stations WHERE status='published'),'publishes all stations');
  SELECT content_version INTO first_version FROM public.mmi_stations WHERE station_id='MMI_001';
  PERFORM public.publish_mmi_workbook_batch((draft->>'id')::uuid);
  PERFORM pg_temp.check_workbook((SELECT content_version=first_version FROM public.mmi_stations WHERE station_id='MMI_001'),'publication retries are harmless');

  preview := public.preview_mmi_workbook(worksheet);
  PERFORM pg_temp.check_workbook(preview->0->>'change'='unchanged' AND preview->1->>'change'='unchanged','reupload skips identical content');
  PERFORM pg_temp.check_workbook(jsonb_typeof(preview->0)='object' AND preview->0->'details'='[]'::jsonb,'unchanged entries retain their empty detail arrays');

  replacement := jsonb_set(other_station,'{questions,0,criteria}',jsonb_build_array(
    jsonb_set(other_station->'questions'->0->'criteria'->0,'{bulletText}','"Edited criterion"')));
  worksheet := jsonb_build_array(pg_temp.operation(replacement));
  preview := public.preview_mmi_workbook(worksheet);
  draft := public.save_mmi_workbook_draft(worksheet,preview,'Rubric.xlsx',gen_random_uuid());
  PERFORM public.publish_mmi_workbook_batch((draft->>'id')::uuid);
  PERFORM pg_temp.check_workbook((SELECT count(*)=2 FROM public.mmi_marking_criteria WHERE sub_q_id='MMI_002-q1'),'omitted marking criteria remain');

  INSERT INTO public.candidate_mmi_station_prompt_snapshots(sub_question_id,prompt_text) VALUES ('MMI_001-q1','Question 1');
  replacement := jsonb_set(original,'{questions,0,questionText}','"Replacement question"');
  replacement := jsonb_set(replacement,'{questions}',jsonb_build_array(replacement->'questions'->0));
  worksheet := jsonb_build_array(pg_temp.operation(replacement,'upsert','["MMI_001-q1"]'));
  preview := public.preview_mmi_workbook(worksheet);
  PERFORM pg_temp.check_workbook(preview->0->>'change'='update','classifies explicit replacement');
  PERFORM pg_temp.check_workbook((preview->0->'details')::text LIKE '%Replacement question%','preview shows the updated question excerpt');
  draft := public.save_mmi_workbook_draft(worksheet,preview,'Revision.xlsx',gen_random_uuid());
  PERFORM pg_temp.check_workbook((SELECT status='published' AND content_version=first_version FROM public.mmi_stations WHERE station_id='MMI_001'),'revision drafts leave current release online');
  PERFORM public.publish_mmi_workbook_batch((draft->>'id')::uuid);
  PERFORM pg_temp.check_workbook((SELECT count(*)=5 FROM public.mmi_sub_questions WHERE station_id='MMI_001'),'omitted questions remain');
  PERFORM pg_temp.check_workbook((SELECT question_text='Replacement question' FROM public.mmi_sub_questions WHERE sub_q_id='MMI_001-q1'),'publishes replacement in original slot');
  PERFORM pg_temp.check_workbook((SELECT prompt_text='Question 1' FROM public.candidate_mmi_station_prompt_snapshots WHERE sub_question_id='MMI_001-q1'),'historical snapshot remains');
  INSERT INTO public.candidate_mmi_station_prompt_snapshots(sub_question_id,prompt_text)
    SELECT q->>'subQuestionId',q->>'questionText' FROM public.mmi_station_versions v
    CROSS JOIN LATERAL jsonb_array_elements(v.content_snapshot->'questions') q
    WHERE v.station_id='MMI_001' AND v.version=first_version AND q->>'subQuestionId'='MMI_001-q1';
  PERFORM pg_temp.check_workbook(public.preview_mmi_workbook(worksheet)->0->>'change'='unchanged','replacement reupload stays unchanged');

  worksheet := jsonb_build_array(pg_temp.operation(jsonb_set(original,'{questions}','[]'),'upsert','["MMI_001-q2"]'));
  PERFORM pg_temp.check_workbook(public.preview_mmi_workbook(worksheet)->0->>'change'='conflict','publish requires a replacement');
  replacement := jsonb_set(original,'{questions,0,criteria,0,sourceWeight}','"bad"');
  worksheet := jsonb_build_array(pg_temp.operation(replacement));
  PERFORM pg_temp.check_workbook(public.preview_mmi_workbook(worksheet)->0->>'change'='conflict','invalid rubric data is reported before draft save');
  worksheet := jsonb_build_array(pg_temp.operation(original,'upsert','["typo-in-question-id"]'));
  PERFORM pg_temp.check_workbook(public.preview_mmi_workbook(worksheet)->0->>'change'='conflict','an unknown explicit removal is reported');

  replacement := jsonb_set(other_station,'{questions,0,subQuestionId}','"MMI_002-replacement"');
  replacement := jsonb_set(replacement,'{questions,0,criteria}',jsonb_build_array(
    jsonb_build_object('criterionId','MMI_002-new-rubric','order',1,'bulletText','Replacement criterion','sourceWeight',1,'domain',NULL)));
  worksheet := jsonb_build_array(pg_temp.operation(replacement,'upsert','["MMI_002-q1"]'));
  preview := public.preview_mmi_workbook(worksheet);
  PERFORM pg_temp.check_workbook(preview->0->>'change'='conflict','a saved station version protects its question ID even before any candidate uses it');
  -- Simulate an old, unversioned draft for the unused-ID path.
  DELETE FROM public.mmi_station_versions WHERE station_id='MMI_002';
  preview := public.preview_mmi_workbook(worksheet);
  PERFORM pg_temp.check_workbook(preview->0->>'change'='update','permits a new ID for an unversioned explicit replacement');
  draft := public.save_mmi_workbook_draft(worksheet,preview,'New question ID.xlsx',gen_random_uuid());
  PERFORM public.publish_mmi_workbook_batch((draft->>'id')::uuid);
  PERFORM pg_temp.check_workbook(
    EXISTS (SELECT 1 FROM public.mmi_sub_questions WHERE sub_q_id='MMI_002-replacement')
    AND NOT EXISTS (SELECT 1 FROM public.mmi_sub_questions WHERE sub_q_id='MMI_002-q1'),
    'explicit removal swaps only the indicated unused question');
  PERFORM pg_temp.check_workbook(public.preview_mmi_workbook(worksheet)->0->>'change'='unchanged','removed ID stays removed on reupload');

  worksheet := jsonb_build_array(pg_temp.operation(original,'archive'),pg_temp.operation(other_station,'archive'));
  preview := public.preview_mmi_workbook(worksheet);
  draft := public.save_mmi_workbook_draft(worksheet,preview,'Archive.xlsx',gen_random_uuid());
  pending_id := (draft->>'id')::uuid;
  UPDATE public.mmi_stations SET content_version=content_version+1 WHERE station_id='MMI_002';
  BEGIN
    PERFORM public.publish_mmi_workbook_batch(pending_id);
    RAISE EXCEPTION 'expected version conflict';
  EXCEPTION WHEN serialization_failure THEN NULL;
  END;
  PERFORM pg_temp.check_workbook((SELECT count(*)=2 FROM public.mmi_stations WHERE status='published'),'one conflict blocks the whole batch');

  worksheet := jsonb_build_array(pg_temp.operation(other_station,'archive'));
  draft := public.save_mmi_workbook_draft(worksheet,public.preview_mmi_workbook(worksheet),'Explicit.xlsx',gen_random_uuid());
  PERFORM public.publish_mmi_workbook_batch((draft->>'id')::uuid);
  PERFORM pg_temp.check_workbook((SELECT status='archived' FROM public.mmi_stations WHERE station_id='MMI_002'),'archives explicit station');
  PERFORM pg_temp.check_workbook((SELECT status='published' FROM public.mmi_stations WHERE station_id='MMI_001'),'omitted station remains published');
END;
$$;

SELECT pg_temp.check_workbook(
  public.preview_mmi_workbook(jsonb_build_array(
    pg_temp.operation(pg_temp.station('MMI_003','Scenario')),
    pg_temp.operation(pg_temp.station('MMI_003','Scenario'))))->0->>'change'='conflict',
  'duplicate station ID is a preview conflict');

DO $$
DECLARE
  station jsonb := pg_temp.station('MMI_004','Preview validation scenario');
  preview jsonb;
BEGIN
  station := jsonb_set(station,'{imageUrl}','"http://invalid.example/image.png"');
  preview := public.preview_mmi_workbook(jsonb_build_array(pg_temp.operation(station)));
  PERFORM pg_temp.check_workbook(preview->0->>'change'='conflict','preview rejects an image URL that the writer would reject');

  station := jsonb_set(pg_temp.station('MMI_005','Preview validation scenario'),'{universityTags}','["nus","NUS"]'::jsonb);
  preview := public.preview_mmi_workbook(jsonb_build_array(pg_temp.operation(station)));
  PERFORM pg_temp.check_workbook(preview->0->>'change'='conflict','preview rejects duplicate normalized university tags');

  station := jsonb_set(pg_temp.station('MMI_006','Preview validation scenario'),'{universityTags}',jsonb_build_array(repeat('x',101)));
  preview := public.preview_mmi_workbook(jsonb_build_array(pg_temp.operation(station)));
  PERFORM pg_temp.check_workbook(preview->0->>'change'='conflict','preview rejects oversized university tags');

  station := jsonb_set(pg_temp.station('MMI_007','Preview validation scenario'),'{questions,0,modelAnswerCached}',to_jsonb(repeat('x',20001)));
  preview := public.preview_mmi_workbook(jsonb_build_array(pg_temp.operation(station)));
  PERFORM pg_temp.check_workbook(preview->0->>'change'='conflict','preview rejects an oversized model answer');
  PERFORM pg_temp.check_workbook((preview->0->'details')::text LIKE '%MMI_007-q1%model_answer_cached%20,000%','preview identifies the offending question and model_answer_cached limit');

  station := jsonb_set(pg_temp.station('MMI_010','Preview validation scenario'),'{questions,0,criteria,0,sourceWeight}','"bad"');
  preview := public.preview_mmi_workbook(jsonb_build_array(pg_temp.operation(station),pg_temp.operation(pg_temp.station('MMI_011','Independent valid scenario'))));
  PERFORM pg_temp.check_workbook(preview->0->>'change'='conflict' AND preview->1->>'change'='new','a malformed row remains isolated from another station preview');
END;
$$;

DO $$
DECLARE
  valid_changes jsonb := jsonb_build_array(pg_temp.operation(pg_temp.station('MMI_008','Current preview scenario')));
  valid_entries jsonb;
  valid_draft jsonb;
  legacy_station jsonb := jsonb_set(pg_temp.station('MMI_009','Legacy validation scenario'),'{imageUrl}','"http://invalid.example/image.png"');
  legacy_batch_id uuid;
  stale_batch_id uuid;
BEGIN
  valid_entries := public.preview_mmi_workbook(valid_changes);
  valid_draft := public.save_mmi_workbook_draft(valid_changes,valid_entries,'Current preview.xlsx',gen_random_uuid());
  PERFORM pg_temp.check_workbook(
    public.preview_mmi_workbook_batch((valid_draft->>'id')::uuid) = valid_entries,
    'current preview returns matching entries for a valid saved draft');

  INSERT INTO public.mmi_workbook_batches(created_by,request_id,label,changes,entries)
    VALUES ('00000000-0000-4000-8000-000000000002',gen_random_uuid(),'Legacy invalid.xlsx',
      jsonb_build_array(pg_temp.operation(legacy_station)),
      jsonb_build_array(jsonb_build_object('stationId','MMI_009','change','new','version',NULL,'details',jsonb_build_array('Legacy preview'))))
    RETURNING id INTO legacy_batch_id;
  PERFORM pg_temp.check_workbook(
    public.preview_mmi_workbook_batch(legacy_batch_id)->0->>'change'='conflict',
    'current preview returns conflicts for an invalid legacy draft');
  BEGIN
    PERFORM public.publish_mmi_workbook_batch(legacy_batch_id);
    RAISE EXCEPTION 'invalid legacy workbook draft should not publish';
  EXCEPTION WHEN serialization_failure THEN NULL;
  END;

  INSERT INTO public.mmi_workbook_batches(created_by,request_id,label,changes,entries)
    VALUES ('00000000-0000-4000-8000-000000000002',gen_random_uuid(),'Stale valid.xlsx',valid_changes,
      jsonb_build_array(jsonb_build_object('stationId','MMI_008','change','new','version',NULL,'details',jsonb_build_array('Old preview'))))
    RETURNING id INTO stale_batch_id;
  BEGIN
    PERFORM public.preview_mmi_workbook_batch(stale_batch_id);
    RAISE EXCEPTION 'stale valid workbook preview should fail';
  EXCEPTION WHEN serialization_failure THEN NULL;
  END;
END;
$$;

DO $$
DECLARE
  station jsonb;
  preview jsonb;
BEGIN
  station := public.mmi_workbook_read_station('MMI_001')->'station';
  station := jsonb_set(station, '{universityTags}', (
    SELECT jsonb_agg(lpad(n::text, 100, 'x')) FROM generate_series(1,50) n
  ));
  preview := public.preview_mmi_workbook(jsonb_build_array(pg_temp.operation(station)));
  PERFORM pg_temp.check_workbook(preview->0->>'change'='update','maximum valid university tags remain previewable');
  PERFORM pg_temp.check_workbook(NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements_text(preview->0->'details') detail WHERE char_length(detail) > 1000
  ),'preview details stay within the client response contract');
END;
$$;

SET request.jwt.claim.sub = '00000000-0000-4000-8000-000000000003';
DO $$
BEGIN
  PERFORM public.list_mmi_workbook_batches();
  RAISE EXCEPTION 'unauthorized account could list workbooks';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END;
$$;
DO $$
BEGIN
  PERFORM public.preview_mmi_workbook_batch('00000000-0000-4000-8000-000000000000');
  RAISE EXCEPTION 'unauthorized account could preview a workbook';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END;
$$;
\echo MMI workbook import SQL proof passed
