BEGIN;

-- The initial importer is deployed. Preserve its preparation logic and add a
-- forward validation layer that mirrors the private station writer.
ALTER FUNCTION public.mmi_workbook_prepare(jsonb) RENAME TO mmi_workbook_prepare_unchecked;

CREATE FUNCTION public.mmi_workbook_validate_station(p_station jsonb)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  station jsonb := p_station;
  questions jsonb := station->'questions';
  tags jsonb := station->'universityTags';
  question_id text;
  errors text[] := '{}';
BEGIN
  IF jsonb_typeof(station) IS DISTINCT FROM 'object' THEN
    RETURN ARRAY['Station data has invalid structure.'];
  END IF;

  IF (SELECT count(*) FROM jsonb_object_keys(station)) <> 10
    OR NOT station ?& ARRAY['stationId','expectedVersion','category','topic','difficulty','universityTags','prepTimeSec','imageUrl','scenarioText','questions'] THEN
    errors := array_append(errors, 'Station data has missing or unexpected fields.');
  END IF;
  IF jsonb_typeof(station->'stationId') IS DISTINCT FROM 'string'
    OR station->>'stationId' !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$'
    OR jsonb_typeof(station->'category') IS DISTINCT FROM 'string'
    OR char_length(btrim(station->>'category')) > 100
    OR jsonb_typeof(station->'topic') IS DISTINCT FROM 'string'
    OR char_length(btrim(station->>'topic')) > 100
    OR jsonb_typeof(station->'difficulty') IS DISTINCT FROM 'string'
    OR station->>'difficulty' NOT IN ('foundation','intermediate','advanced')
    OR jsonb_typeof(station->'prepTimeSec') IS DISTINCT FROM 'number'
    OR station->>'prepTimeSec' <> '60'
    OR jsonb_typeof(station->'scenarioText') IS DISTINCT FROM 'string'
    OR char_length(station->>'scenarioText') > 10000 THEN
    errors := array_append(errors, 'Station fields must use valid text, difficulty and preparation-time values.');
  END IF;
  IF jsonb_typeof(station->'imageUrl') NOT IN ('null','string')
    OR (jsonb_typeof(station->'imageUrl') = 'string' AND (char_length(station->>'imageUrl') > 2000 OR station->>'imageUrl' !~ '^https://[^[:space:]@]+$')) THEN
    errors := array_append(errors, 'Image URL must be a secure HTTPS URL no longer than 2,000 characters.');
  END IF;

  IF jsonb_typeof(tags) IS DISTINCT FROM 'array' OR jsonb_array_length(tags) > 50 THEN
    errors := array_append(errors, 'University tags must contain at most 50 values.');
  ELSIF EXISTS (SELECT 1 FROM jsonb_array_elements(tags) tag(value) WHERE jsonb_typeof(tag.value) IS DISTINCT FROM 'string' OR char_length(btrim(tag.value #>> '{}')) NOT BETWEEN 1 AND 100) THEN
    errors := array_append(errors, 'Each university tag must contain 1 to 100 characters.');
  ELSIF (SELECT count(*) <> count(DISTINCT lower(btrim(tag.value #>> '{}'))) FROM jsonb_array_elements(tags) tag(value)) THEN
    errors := array_append(errors, 'University tags must be unique after normalisation.');
  END IF;

  IF jsonb_typeof(questions) IS DISTINCT FROM 'array' OR jsonb_array_length(questions) > 5 THEN
    errors := array_append(errors, 'Question rows must contain at most five entries.');
    RETURN errors;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(questions) question(value) WHERE jsonb_typeof(question.value) IS DISTINCT FROM 'object') THEN
    errors := array_append(errors, 'Each question row must contain question fields.');
    RETURN errors;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(questions) question(value) WHERE jsonb_typeof(question.value->'criteria') IS DISTINCT FROM 'array') THEN
    errors := array_append(errors, 'Each question must have a marking criteria list.');
    RETURN errors;
  END IF;
  FOR question_id IN
    SELECT question->>'subQuestionId' FROM jsonb_array_elements(questions) question
    WHERE jsonb_typeof(question->'modelAnswerCached') NOT IN ('null','string')
      OR (jsonb_typeof(question->'modelAnswerCached') = 'string' AND char_length(question->>'modelAnswerCached') > 20000)
  LOOP
    errors := array_append(errors, format('For question %s, model_answer_cached must be blank or text of up to 20,000 characters.', question_id));
  END LOOP;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(questions) question(value)
    WHERE (SELECT count(*) FROM jsonb_object_keys(question.value)) <> 6
      OR NOT question.value ?& ARRAY['subQuestionId','order','questionText','timeLimitSec','modelAnswerCached','criteria']
      OR jsonb_typeof(question.value->'subQuestionId') IS DISTINCT FROM 'string'
      OR question.value->>'subQuestionId' !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$'
      OR jsonb_typeof(question.value->'order') IS DISTINCT FROM 'number'
      OR question.value->>'order' !~ '^[1-5]$'
      OR jsonb_typeof(question.value->'questionText') IS DISTINCT FROM 'string'
      OR char_length(question.value->>'questionText') > 10000
      OR jsonb_typeof(question.value->'timeLimitSec') IS DISTINCT FROM 'number'
      OR question.value->>'timeLimitSec' <> '120'
      OR jsonb_array_length(question.value->'criteria') > 20
  ) THEN
    errors := array_append(errors, 'Check the question IDs, fields, order, timing and number of criteria.');
    RETURN errors;
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(questions) question(value)
    CROSS JOIN LATERAL jsonb_array_elements(question.value->'criteria') criterion(value)
    WHERE jsonb_typeof(criterion.value) IS DISTINCT FROM 'object'
  ) THEN
    errors := array_append(errors, 'Marking criteria have invalid fields, text or weights.');
    RETURN errors;
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(questions) question(value)
    CROSS JOIN LATERAL jsonb_array_elements(question.value->'criteria') criterion(value)
    WHERE (SELECT count(*) FROM jsonb_object_keys(criterion.value)) <> 5
      OR NOT criterion.value ?& ARRAY['criterionId','order','bulletText','domain','sourceWeight']
      OR jsonb_typeof(criterion.value->'criterionId') IS DISTINCT FROM 'string'
      OR criterion.value->>'criterionId' !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$'
      OR jsonb_typeof(criterion.value->'order') IS DISTINCT FROM 'number'
      OR criterion.value->>'order' !~ '^(?:[1-9]|1[0-9]|20)$'
      OR jsonb_typeof(criterion.value->'bulletText') IS DISTINCT FROM 'string'
      OR char_length(criterion.value->>'bulletText') > 2000
      OR jsonb_typeof(criterion.value->'domain') NOT IN ('null','string')
      OR (jsonb_typeof(criterion.value->'domain') = 'string' AND char_length(criterion.value->>'domain') > 100)
      OR CASE WHEN jsonb_typeof(criterion.value->'sourceWeight') = 'number'
        THEN (criterion.value->>'sourceWeight')::numeric <= 0 OR (criterion.value->>'sourceWeight')::numeric > 1000000
        ELSE true END
  ) THEN
    errors := array_append(errors, 'Marking criteria have invalid fields, text or weights.');
  END IF;
  RETURN errors;
END;
$$;

CREATE FUNCTION public.mmi_workbook_prepare(p_change jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  result jsonb;
  validation_errors text[];
BEGIN
  result := public.mmi_workbook_prepare_unchecked(p_change);
  -- Only new and updated stations go through the station writer.
  IF result->'entry'->>'change' IN ('new', 'update') THEN
    validation_errors := public.mmi_workbook_validate_station(result->'station');
    IF cardinality(validation_errors) > 0 THEN
      RETURN jsonb_set(result, '{entry}', (result->'entry') || jsonb_build_object('change', 'conflict', 'details', to_jsonb(validation_errors)));
    END IF;
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements_text(result->'entry'->'details') detail
    WHERE char_length(detail) > 1000
  ) THEN
    result := jsonb_set(result, '{entry,details}', (
      SELECT jsonb_agg(CASE WHEN char_length(detail) > 1000 THEN left(detail,999) || '…' ELSE detail END ORDER BY ord)
      FROM jsonb_array_elements_text(result->'entry'->'details') WITH ORDINALITY AS details(detail, ord)
    ));
  END IF;
  RETURN result;
END;
$$;

CREATE FUNCTION public.preview_mmi_workbook_batch(p_batch_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  batch public.mmi_workbook_batches;
  entries jsonb;
BEGIN
  PERFORM public.require_mmi_workbook_editor();
  IF p_batch_id IS NULL THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'workbook_batch_not_found'; END IF;
  SELECT * INTO batch FROM public.mmi_workbook_batches WHERE id = p_batch_id;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'workbook_batch_not_found'; END IF;
  IF batch.published_at IS NOT NULL THEN RETURN batch.entries; END IF;
  entries := public.preview_mmi_workbook(batch.changes);
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(entries) entry WHERE entry->>'change' = 'conflict') THEN RETURN entries; END IF;
  IF entries IS DISTINCT FROM batch.entries THEN RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'workbook_preview_changed'; END IF;
  RETURN entries;
END;
$$;

REVOKE ALL ON FUNCTION public.mmi_workbook_validate_station(jsonb), public.mmi_workbook_prepare_unchecked(jsonb), public.mmi_workbook_prepare(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.preview_mmi_workbook_batch(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.preview_mmi_workbook_batch(uuid) TO authenticated;

COMMIT;
