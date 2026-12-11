-- Reuse the local proof cluster after its candidate fixtures have finished practice.
CREATE TEMP TABLE previous_notice AS
  SELECT * FROM public.mmi_privacy_notices WHERE is_active;
\ir ../../supabase/migrations/20261205000000_public_scoring_provider_notice.sql
\ir ../../supabase/migrations/20261205000000_public_scoring_provider_notice.sql
DO $$ BEGIN
  ASSERT (SELECT count(*) = 1 FROM public.mmi_privacy_notices WHERE is_active);
  ASSERT EXISTS (SELECT 1 FROM public.mmi_privacy_notices WHERE version = '2026-12-05.1'
    AND is_active AND published_at IS NOT NULL AND processor_name LIKE '%OpenAI%');
  ASSERT EXISTS (SELECT 1 FROM public.mmi_privacy_notices n JOIN previous_notice p USING(version)
    WHERE NOT n.is_active AND n.notice_text = p.notice_text AND n.published_at = p.published_at);
  ASSERT EXISTS (SELECT 1 FROM public.candidate_mmi_station_sessions
    WHERE user_id = '00000000-0000-4000-8000-000000000100' AND privacy_notice_version = '2026-12-04.1');
END; $$;
CREATE TEMP TABLE scoring_notice AS SELECT * FROM public.mmi_privacy_notices WHERE is_active;
\ir ../../supabase/migrations/20261211002000_trial_retention_privacy_notice.sql
\ir ../../supabase/migrations/20261211002000_trial_retention_privacy_notice.sql
DO $$ BEGIN
  ASSERT (SELECT count(*) = 1 FROM public.mmi_privacy_notices WHERE is_active);
  ASSERT EXISTS (SELECT 1 FROM public.mmi_privacy_notices WHERE is_active AND version='2026-12-12.1');
  ASSERT EXISTS (SELECT 1 FROM public.mmi_privacy_notices n JOIN scoring_notice s USING(version)
    WHERE NOT n.is_active AND n.notice_text=s.notice_text AND n.published_at=s.published_at);
END; $$;
SET request.jwt.claim.role='authenticated';
SET request.jwt.claim.sub='00000000-0000-4000-8000-000000000100';
SET ROLE authenticated;
DO $$ BEGIN
  ASSERT (public.get_candidate_onboarding_notice_status('2026-12-12.1')->>'acknowledgementRequired') = 'true';
  ASSERT public.complete_candidate_onboarding('Oxford',2027,'2026-12-12.1')->>'acknowledged' = 'true';
  ASSERT (public.get_candidate_onboarding_notice_status('2026-12-12.1')->>'acknowledgementRequired') = 'false';
END; $$;
RESET ROLE;
