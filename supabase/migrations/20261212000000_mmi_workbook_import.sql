BEGIN;

CREATE TABLE public.mmi_workbook_editors (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE
);

CREATE TABLE public.mmi_workbook_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  request_id uuid NOT NULL,
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 200),
  changes jsonb NOT NULL,
  entries jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_at timestamptz,
  published_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  UNIQUE (created_by, request_id)
);

CREATE TABLE public.mmi_workbook_retirements (
  question_id text PRIMARY KEY,
  station_id text NOT NULL REFERENCES public.mmi_stations(station_id),
  batch_id uuid NOT NULL REFERENCES public.mmi_workbook_batches(id)
);

ALTER TABLE public.mmi_workbook_editors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mmi_workbook_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mmi_workbook_retirements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mmi_workbook_editors, public.mmi_workbook_batches, public.mmi_workbook_retirements FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.get_mmi_workbook_access()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT auth.role() IS NOT DISTINCT FROM 'authenticated' AND EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = auth.uid()
      AND (p.is_admin IS TRUE OR EXISTS (SELECT 1 FROM public.mmi_workbook_editors e WHERE e.user_id = p.id))
  );
$$;

CREATE FUNCTION public.require_mmi_workbook_editor()
RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT public.get_mmi_workbook_access() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'workbook editor access required';
  END IF;
  RETURN auth.uid();
END;
$$;

-- Use the same validated, audited writes as the station editor. The copies
-- are private and the published-content guard remains active in both.
DO $$
DECLARE
  fn record;
  definition text;
BEGIN
  FOR fn IN SELECT * FROM (VALUES
    ('get_admin_mmi_station', 'text', 'mmi_workbook_read_station'),
    ('save_admin_mmi_station', 'jsonb,integer', 'mmi_workbook_write_station'),
    ('set_admin_mmi_station_status', 'text,integer,text', 'mmi_workbook_write_status')
  ) AS f(name,signature,private_name)
  LOOP
    definition := pg_get_functiondef(format('public.%I(%s)',fn.name,fn.signature)::regprocedure);
    IF position('v_admin_id := public.require_mmi_admin();' IN definition) = 0 THEN
      RAISE EXCEPTION 'Cannot safely adapt station function %', fn.name;
    END IF;
    definition := replace(definition,'FUNCTION public.'||fn.name||'(', 'FUNCTION public.'||fn.private_name||'(');
    EXECUTE replace(definition,'v_admin_id := public.require_mmi_admin();','v_admin_id := public.require_mmi_workbook_editor();');
    EXECUTE format('REVOKE ALL ON FUNCTION public.%I(%s) FROM PUBLIC, anon, authenticated, service_role',fn.private_name,fn.signature);
  END LOOP;
END;
$$;

CREATE FUNCTION public.mmi_workbook_question_has_history(p_station_id text, p_id text)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
      SELECT 1 FROM public.mmi_station_versions v WHERE v.station_id=p_station_id
        AND v.content_snapshot->'questions' @> jsonb_build_array(jsonb_build_object('subQuestionId',p_id))
    )
    OR EXISTS (SELECT 1 FROM public.candidate_mmi_station_prompt_snapshots WHERE sub_question_id = p_id)
    OR EXISTS (SELECT 1 FROM public.mmi_scoring_rubrics WHERE standard_sub_q_id = p_id)
    OR EXISTS (SELECT 1 FROM public.mmi_prompt_attempts WHERE standard_sub_q_id = p_id)
    OR EXISTS (SELECT 1 FROM public.mmi_attempt_prompt_snapshots WHERE standard_sub_q_id = p_id);
$$;

CREATE FUNCTION public.mmi_workbook_merge_criteria(p_incoming jsonb, p_current jsonb)
RETURNS jsonb
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce(jsonb_agg(value ORDER BY lpad(value->>'order',2,'0'),value->>'criterionId'),'[]'::jsonb)
  FROM (
    SELECT value FROM jsonb_array_elements(p_incoming)
    UNION ALL
    SELECT value FROM jsonb_array_elements(p_current) current
    WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_incoming) incoming WHERE incoming->>'criterionId'=current->>'criterionId')
  ) criteria;
$$;

CREATE FUNCTION public.mmi_workbook_excerpt(p_text text)
RETURNS text
LANGUAGE sql IMMUTABLE STRICT
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT left(p_text,180)||CASE WHEN length(p_text)>180 THEN '…' ELSE '' END;
$$;

CREATE FUNCTION public.mmi_workbook_prepare(p_change jsonb)
RETURNS jsonb
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  incoming jsonb := p_change->'station';
  incoming_questions jsonb := incoming->'questions';
  removed jsonb := p_change->'removeQuestionIds';
  station_id_value text := incoming->>'stationId';
  current_station jsonb;
  current_questions jsonb;
  merged_questions jsonb;
  current_status text;
  current_version integer;
  label text := 'conflict';
  details text[] := '{}';
  metadata_key text;
  changed_question record;
BEGIN
  IF station_id_value IS NULL OR station_id_value !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$'
    OR p_change->>'action' IS NULL OR p_change->>'action' NOT IN ('archive','upsert')
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_workbook_entry';
  END IF;

  SELECT s.status, s.content_version INTO current_status, current_version
  FROM public.mmi_stations s WHERE s.station_id = station_id_value;
  IF FOUND THEN
    current_station := public.mmi_workbook_read_station(station_id_value)->'station';
  END IF;
  current_questions := coalesce(current_station->'questions','[]'::jsonb);

  IF p_change->>'action' = 'archive' THEN
    IF current_status IS NULL THEN
      details := ARRAY['Station ID does not exist in the question bank.'];
    ELSIF current_status = 'archived' THEN
      label := 'unchanged';
    ELSE
      label := 'archive';
      details := ARRAY['Remove this station from future practice.'];
    END IF;
  ELSIF jsonb_typeof(incoming_questions) IS DISTINCT FROM 'array' OR jsonb_typeof(removed) IS DISTINCT FROM 'array'
    OR jsonb_typeof(incoming->'universityTags') IS DISTINCT FROM 'array'
  THEN
    details := ARRAY['Station metadata, questions or removal list is invalid.'];
  ELSIF jsonb_array_length(incoming_questions) > 5 OR jsonb_array_length(removed) > 5 THEN
    details := ARRAY['A station can have up to five question rows or removal actions.'];
  ELSIF EXISTS (
    SELECT 1 FROM jsonb_array_elements(incoming_questions) q
    WHERE q->>'subQuestionId' IS NULL OR q->>'subQuestionId' !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$'
      OR q->>'order' IS NULL OR q->>'order' !~ '^[1-5]$'
      OR jsonb_typeof(q->'criteria') IS DISTINCT FROM 'array'
  ) OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(removed) r
    WHERE jsonb_typeof(r) <> 'string' OR (r #>> '{}') !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$'
  ) THEN
    details := ARRAY['Use stable question IDs, valid question order and marking criteria.'];
  ELSE
    SELECT coalesce(jsonb_agg(value ORDER BY value->>'order'), '[]'::jsonb)
      INTO merged_questions
    FROM (
      SELECT jsonb_set(n.value,'{criteria}',public.mmi_workbook_merge_criteria(n.value->'criteria',
        CASE WHEN NOT (removed ? (n.value->>'subQuestionId')) THEN coalesce(o.value->'criteria','[]'::jsonb)
          ELSE '[]'::jsonb END)) AS value
      FROM jsonb_array_elements(incoming_questions) n(value)
      LEFT JOIN jsonb_array_elements(current_questions) o(value)
        ON o.value->>'subQuestionId' = n.value->>'subQuestionId'
      UNION ALL
      SELECT o.value FROM jsonb_array_elements(current_questions) o(value)
      WHERE NOT (removed ? (o.value->>'subQuestionId'))
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(incoming_questions) n WHERE n->>'subQuestionId' = o.value->>'subQuestionId')
    ) q;

    incoming := (incoming - 'expectedVersion') || jsonb_build_object('expectedVersion',current_version,'questions',merged_questions);

    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(removed) r
      WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(current_questions) q WHERE q->>'subQuestionId' = r)
        AND NOT EXISTS (SELECT 1 FROM public.mmi_workbook_retirements t WHERE t.question_id=r AND t.station_id=station_id_value)
    ) THEN
      details := ARRAY['A requested removal does not match a question in this station. Check the question ID.'];
    ELSIF EXISTS (
      SELECT 1 FROM jsonb_array_elements(current_questions) q
      WHERE removed ? (q->>'subQuestionId') AND public.mmi_workbook_question_has_history(station_id_value,q->>'subQuestionId')
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(merged_questions) m WHERE m->>'subQuestionId' = q->>'subQuestionId' AND m->>'order' = q->>'order')
    ) THEN
      details := ARRAY['A stored version references this question. Replace its content in the same slot and keep its question ID.'];
    ELSIF EXISTS (
      SELECT 1 FROM jsonb_array_elements(merged_questions) q
      JOIN public.mmi_sub_questions used ON used.sub_q_id = q->>'subQuestionId'
      WHERE used.station_id <> station_id_value
    ) OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(merged_questions) q
      JOIN public.mmi_workbook_retirements retired ON retired.question_id=q->>'subQuestionId'
    ) OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(merged_questions) q CROSS JOIN LATERAL jsonb_array_elements(q->'criteria') c
      JOIN public.mmi_marking_criteria used ON used.criterion_id = c->>'criterionId'
      WHERE used.sub_q_id <> q->>'subQuestionId'
    ) THEN
      details := ARRAY['A question or criterion ID already belongs to different content.'];
    ELSIF coalesce(length(btrim(incoming->>'scenarioText')),0) NOT BETWEEN 1 AND 10000
      OR coalesce(length(btrim(incoming->>'category')),0) NOT BETWEEN 1 AND 100
      OR coalesce(length(btrim(incoming->>'topic')),0) NOT BETWEEN 1 AND 100
      OR coalesce(incoming->>'difficulty','') NOT IN ('foundation','intermediate','advanced')
      OR incoming->>'prepTimeSec' IS DISTINCT FROM '60'
    THEN
      details := ARRAY['Complete the scenario, category, topic, difficulty and preparation time.'];
    ELSIF jsonb_array_length(merged_questions) <> 5
      OR (SELECT count(DISTINCT q->>'order') FROM jsonb_array_elements(merged_questions) q) <> 5
      OR (SELECT count(DISTINCT q->>'subQuestionId') FROM jsonb_array_elements(merged_questions) q) <> 5
      OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(merged_questions) q
        WHERE coalesce(length(btrim(q->>'questionText')),0) NOT BETWEEN 1 AND 10000
          OR q->>'timeLimitSec' IS DISTINCT FROM '120' OR jsonb_array_length(q->'criteria') NOT BETWEEN 1 AND 20
      )
    THEN
      details := ARRAY['Publishing requires five distinct questions in slots 1–5 with marking criteria. Add a replacement for a removed question.'];
    ELSIF EXISTS (
      SELECT 1 FROM jsonb_array_elements(merged_questions) q
      CROSS JOIN LATERAL jsonb_array_elements(q->'criteria') c
      WHERE jsonb_typeof(c->'criterionId') IS DISTINCT FROM 'string' OR c->>'criterionId' !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$'
        OR jsonb_typeof(c->'order') IS DISTINCT FROM 'number' OR c->>'order' !~ '^(?:[1-9]|1[0-9]|20)$'
        OR jsonb_typeof(c->'bulletText') IS DISTINCT FROM 'string' OR length(btrim(c->>'bulletText')) NOT BETWEEN 1 AND 2000
        OR jsonb_typeof(c->'domain') IS NULL OR jsonb_typeof(c->'domain') NOT IN ('string','null')
        OR (jsonb_typeof(c->'domain')='string' AND length(btrim(c->>'domain')) NOT BETWEEN 1 AND 100)
        OR CASE WHEN jsonb_typeof(c->'sourceWeight')='number'
          THEN round((c->>'sourceWeight')::numeric,3) NOT BETWEEN 0.001 AND 99999.999 ELSE true END
    ) OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(merged_questions) q
      CROSS JOIN LATERAL jsonb_array_elements(q->'criteria') c
      GROUP BY q->>'subQuestionId',c->>'order' HAVING count(*)>1
    ) THEN
      details := ARRAY['Marking criteria need stable IDs, distinct orders, text and positive weights.'];
    ELSIF current_station IS NULL THEN
      label := 'new';
      details := ARRAY['Create this station and its five questions.'];
    ELSE
      FOREACH metadata_key IN ARRAY ARRAY['scenarioText','category','topic','difficulty','universityTags','imageUrl'] LOOP
        IF incoming->metadata_key IS DISTINCT FROM current_station->metadata_key THEN
          details := array_append(details, CASE metadata_key WHEN 'scenarioText' THEN
            'Scenario changed: “'||public.mmi_workbook_excerpt(current_station->>'scenarioText')||'” → “'||public.mmi_workbook_excerpt(incoming->>'scenarioText')||'”'
            WHEN 'universityTags' THEN 'University tags changed: '||
              (current_station->'universityTags')::text||' → '||(incoming->'universityTags')::text
            WHEN 'imageUrl' THEN 'Image changed'
            ELSE initcap(metadata_key)||' changed: “'||public.mmi_workbook_excerpt(current_station->>metadata_key)||
              '” → “'||public.mmi_workbook_excerpt(incoming->>metadata_key)||'”' END);
        END IF;
      END LOOP;
      FOR changed_question IN
        SELECT q.value AS revised, o.value AS previous
        FROM jsonb_array_elements(merged_questions) q(value)
        FULL JOIN jsonb_array_elements(current_questions) o(value) ON q.value->>'subQuestionId'=o.value->>'subQuestionId'
        WHERE q.value IS DISTINCT FROM o.value
        ORDER BY coalesce(q.value->>'order',o.value->>'order'), q.value IS NOT NULL
      LOOP
        details := array_append(details, 'Question '||coalesce(changed_question.revised->>'order',changed_question.previous->>'order')||
          CASE WHEN changed_question.revised IS NULL THEN ' removed' WHEN changed_question.previous IS NULL THEN ' added'
          WHEN removed ? (changed_question.revised->>'subQuestionId') THEN ' replaced'
          WHEN changed_question.revised->>'questionText' IS DISTINCT FROM changed_question.previous->>'questionText' THEN ' text changed'
          WHEN changed_question.revised->'criteria' IS DISTINCT FROM changed_question.previous->'criteria' THEN ' marking criteria changed'
          ELSE ' changed' END ||
          CASE WHEN changed_question.revised->>'questionText' IS DISTINCT FROM changed_question.previous->>'questionText'
            THEN ': '||concat_ws(' → ',
              '“'||public.mmi_workbook_excerpt(changed_question.previous->>'questionText')||'”',
              '“'||public.mmi_workbook_excerpt(changed_question.revised->>'questionText')||'”')
            ELSE '' END);
      END LOOP;
      IF cardinality(details) = 0 AND current_status <> 'draft' THEN
        label := 'unchanged';
      ELSIF current_status = 'archived' THEN
        details := ARRAY['This station is archived. Restore its draft in the repository before updating it.'];
      ELSE
        label := 'update';
        IF cardinality(details) = 0 THEN details := ARRAY['Publish the existing draft.']; END IF;
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object('station',incoming,'entry',jsonb_build_object(
    'stationId',station_id_value,'change',label,'version',current_version,'details',to_jsonb(details)));
END;
$$;

CREATE FUNCTION public.mmi_workbook_plan(p_changes jsonb)
RETURNS jsonb
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  planned jsonb;
BEGIN
  IF jsonb_typeof(p_changes) IS DISTINCT FROM 'array' OR octet_length(p_changes::text) > 8000000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_workbook_size';
  END IF;
  IF jsonb_array_length(p_changes) NOT BETWEEN 1 AND 250 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_workbook_station_count';
  END IF;

  WITH items AS MATERIALIZED (
    SELECT item, seq, item->'station'->>'stationId' AS id,
      public.mmi_workbook_prepare(item) AS result
    FROM jsonb_array_elements(p_changes) WITH ORDINALITY c(item,seq)
  ), claims AS (
    SELECT id, 'question:'||(q->>'subQuestionId') AS content_id
    FROM items CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(result->'station'->'questions')='array' AND item->>'action'='upsert'
        THEN result->'station'->'questions' ELSE '[]'::jsonb END) q
    UNION ALL
    SELECT id, 'criterion:'||(c->>'criterionId')
    FROM items CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(result->'station'->'questions')='array' AND item->>'action'='upsert'
        THEN result->'station'->'questions' ELSE '[]'::jsonb END) q
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(q->'criteria')='array' THEN q->'criteria' ELSE '[]'::jsonb END) c
  ), duplicates AS (
    SELECT id FROM items GROUP BY id HAVING count(*)>1
    UNION
    SELECT id FROM claims WHERE content_id IN (SELECT content_id FROM claims GROUP BY content_id HAVING count(*)>1)
  )
  SELECT jsonb_agg(CASE WHEN id IN (SELECT id FROM duplicates) THEN
    jsonb_set(result,'{entry}',(result->'entry')||'{"change":"conflict","details":["A station, question or criterion ID is repeated in this batch."]}'::jsonb)
    ELSE result END ORDER BY seq) INTO planned
  FROM items;
  RETURN planned;
END;
$$;

CREATE FUNCTION public.mmi_workbook_entries(p_plan jsonb)
RETURNS jsonb
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT jsonb_agg(item->'entry' ORDER BY seq) FROM jsonb_array_elements(p_plan) WITH ORDINALITY p(item,seq);
$$;

CREATE FUNCTION public.preview_mmi_workbook(p_changes jsonb)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM public.require_mmi_workbook_editor();
  RETURN public.mmi_workbook_entries(public.mmi_workbook_plan(p_changes));
END;
$$;

CREATE FUNCTION public.mmi_workbook_batch_result(p_batch public.mmi_workbook_batches)
RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT jsonb_build_object('id',p_batch.id,'label',p_batch.label,'createdAt',p_batch.created_at,
    'status',CASE WHEN p_batch.published_at IS NULL THEN 'draft' ELSE 'published' END,'entries',p_batch.entries);
$$;

CREATE FUNCTION public.save_mmi_workbook_draft(p_changes jsonb,p_preview jsonb,p_label text,p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  editor_id uuid := public.require_mmi_workbook_editor();
  batch public.mmi_workbook_batches;
  entries jsonb;
BEGIN
  IF p_request_id IS NULL OR coalesce(char_length(btrim(p_label)),0) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_workbook_draft';
  END IF;

  -- Serialize retries before checking the preview against current content.
  PERFORM pg_advisory_xact_lock(hashtextextended(editor_id::text||p_request_id::text,0));
  SELECT * INTO batch FROM public.mmi_workbook_batches WHERE created_by=editor_id AND request_id=p_request_id;
  IF FOUND THEN
    IF (batch.changes,batch.entries,batch.label) IS DISTINCT FROM (p_changes,p_preview,btrim(p_label)) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'workbook_request_id_reused';
    END IF;
    RETURN public.mmi_workbook_batch_result(batch);
  END IF;
  entries := public.preview_mmi_workbook(p_changes);
  IF entries IS DISTINCT FROM p_preview THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'workbook_preview_changed';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(entries) e WHERE e->>'change'='conflict')
    OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(entries) e WHERE e->>'change'<>'unchanged')
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'workbook_has_no_publishable_changes';
  END IF;

  INSERT INTO public.mmi_workbook_batches(created_by,request_id,label,changes,entries)
    VALUES(editor_id,p_request_id,btrim(p_label),p_changes,entries) RETURNING * INTO batch;
  RETURN public.mmi_workbook_batch_result(batch);
END;
$$;

CREATE FUNCTION public.list_mmi_workbook_batches()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM public.require_mmi_workbook_editor();
  RETURN coalesce((
    SELECT jsonb_agg(b.result ORDER BY b.created_at DESC,b.id DESC)
    FROM (SELECT id,created_at,public.mmi_workbook_batch_result(batch) AS result
      FROM public.mmi_workbook_batches batch ORDER BY created_at DESC,id DESC LIMIT 30) b
  ),'[]'::jsonb);
END;
$$;

CREATE FUNCTION public.publish_mmi_workbook_batch(p_batch_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  editor_id uuid := public.require_mmi_workbook_editor();
  batch public.mmi_workbook_batches;
  plan jsonb;
  item jsonb;
  draft jsonb;
  station_id_value text;
  version_value integer;
  result jsonb;
BEGIN
  SELECT * INTO batch FROM public.mmi_workbook_batches WHERE id=p_batch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='workbook_batch_not_found'; END IF;
  IF batch.published_at IS NOT NULL THEN RETURN public.mmi_workbook_batch_result(batch); END IF;

  -- Lock existing stations consistently, then recheck every saved decision.
  PERFORM 1 FROM public.mmi_stations s
    WHERE s.station_id IN (SELECT e->>'stationId' FROM jsonb_array_elements(batch.entries) e)
    ORDER BY s.station_id FOR UPDATE;
  plan := public.mmi_workbook_plan(batch.changes);
  IF public.mmi_workbook_entries(plan) IS DISTINCT FROM batch.entries THEN
    RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='workbook_preview_changed';
  END IF;

  FOR item IN SELECT value FROM jsonb_array_elements(plan) WHERE value->'entry'->>'change'<>'unchanged' LOOP
    station_id_value := item->'entry'->>'stationId';
    version_value := (item->'entry'->>'version')::integer;
    IF item->'entry'->>'change'='archive' THEN
      PERFORM public.mmi_workbook_write_status(station_id_value,version_value,'archived');
      CONTINUE;
    END IF;
    draft := item->'station';

    -- These transactional writes are invisible until the whole batch commits.
    UPDATE public.mmi_stations SET status='draft' WHERE station_id=station_id_value AND status='published';
    WITH retired AS (
      DELETE FROM public.mmi_sub_questions q WHERE q.station_id=station_id_value
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(draft->'questions') n WHERE n->>'subQuestionId'=q.sub_q_id)
      RETURNING q.sub_q_id
    )
    INSERT INTO public.mmi_workbook_retirements(question_id,station_id,batch_id)
      SELECT sub_q_id,station_id_value,batch.id FROM retired;
    UPDATE public.mmi_sub_questions SET order_num=order_num+100 WHERE station_id=station_id_value;
    UPDATE public.mmi_marking_criteria c SET order_num=c.order_num+100
      FROM public.mmi_sub_questions q WHERE q.station_id=station_id_value AND q.sub_q_id=c.sub_q_id;

    result := public.mmi_workbook_write_station(draft,version_value);
    PERFORM public.mmi_workbook_write_status(station_id_value,(result->>'version')::integer,'published');
  END LOOP;

  UPDATE public.mmi_workbook_batches SET published_at=clock_timestamp(),published_by=editor_id
    WHERE id=batch.id RETURNING * INTO batch;
  RETURN public.mmi_workbook_batch_result(batch);
EXCEPTION WHEN unique_violation OR foreign_key_violation THEN
  RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='workbook_content_conflict';
END;
$$;

REVOKE ALL ON FUNCTION public.require_mmi_workbook_editor(), public.mmi_workbook_question_has_history(text,text),
  public.mmi_workbook_merge_criteria(jsonb,jsonb), public.mmi_workbook_excerpt(text),
  public.mmi_workbook_prepare(jsonb), public.mmi_workbook_plan(jsonb), public.mmi_workbook_entries(jsonb),
  public.mmi_workbook_batch_result(public.mmi_workbook_batches) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_mmi_workbook_access(), public.preview_mmi_workbook(jsonb),
  public.save_mmi_workbook_draft(jsonb,jsonb,text,uuid), public.list_mmi_workbook_batches(),
  public.publish_mmi_workbook_batch(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_mmi_workbook_access(), public.preview_mmi_workbook(jsonb),
  public.save_mmi_workbook_draft(jsonb,jsonb,text,uuid), public.list_mmi_workbook_batches(),
  public.publish_mmi_workbook_batch(uuid) TO authenticated;

COMMIT;
