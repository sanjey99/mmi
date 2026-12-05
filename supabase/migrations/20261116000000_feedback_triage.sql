-- Add an administrator-only workflow to existing reports. Original submission
-- and listing RPCs remain compatible with previously deployed clients.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $preflight$
BEGIN
  IF to_regclass('public.cofounder_feedback') IS NULL
    OR to_regprocedure('public.require_mmi_admin()') IS NULL THEN
    RAISE EXCEPTION 'Feedback triage prerequisites missing';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.cofounder_feedback'::regclass)
    OR EXISTS (SELECT 1 FROM unnest(ARRAY['anon','authenticated','service_role']) role_name
      WHERE has_table_privilege(role_name,'public.cofounder_feedback','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) THEN
    RAISE EXCEPTION 'Feedback private table boundary differs from reviewed baseline';
  END IF;
END;
$preflight$;

ALTER TABLE public.cofounder_feedback
  ADD COLUMN triage_status text NOT NULL DEFAULT 'new'
    CHECK (triage_status IN ('new','in_progress','resolved','closed')),
  ADD COLUMN triaged_at timestamptz;
CREATE INDEX cofounder_feedback_triage_idx
  ON public.cofounder_feedback (triage_status,created_at DESC,id);

CREATE FUNCTION public.list_feedback_triage(p_status text DEFAULT 'new', p_limit integer DEFAULT 100)
RETURNS TABLE (id uuid,category text,severity text,screen text,message text,
  app_version text,allow_reply boolean,author_id uuid,created_at timestamptz,status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp
AS $function$
BEGIN
  PERFORM public.require_mmi_admin();
  IF p_status IS NULL OR p_status NOT IN ('all','new','in_progress','resolved','closed')
    OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid feedback filter';
  END IF;
  RETURN QUERY SELECT f.id,f.category,f.severity,f.screen,f.message,f.app_version,
    f.allow_reply,CASE WHEN f.allow_reply THEN f.user_id ELSE NULL END,f.created_at,f.triage_status
  FROM public.cofounder_feedback f
  WHERE p_status='all' OR f.triage_status=p_status
  ORDER BY f.created_at DESC,f.id LIMIT p_limit;
END;
$function$;

CREATE FUNCTION public.set_feedback_triage_status(p_id uuid,p_status text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp
AS $function$
DECLARE v_id uuid;
BEGIN
  PERFORM public.require_mmi_admin();
  IF p_id IS NULL OR p_status IS NULL OR p_status NOT IN ('new','in_progress','resolved','closed') THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid feedback status';
  END IF;
  UPDATE public.cofounder_feedback SET triage_status=p_status,triaged_at=clock_timestamp()
  WHERE id=p_id RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='feedback report unavailable';
  END IF;
  RETURN v_id;
END;
$function$;

ALTER FUNCTION public.list_feedback_triage(text,integer) OWNER TO postgres;
ALTER FUNCTION public.set_feedback_triage_status(uuid,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.list_feedback_triage(text,integer) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.set_feedback_triage_status(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.list_feedback_triage(text,integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_feedback_triage_status(uuid,text) TO authenticated;