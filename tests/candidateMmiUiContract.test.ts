import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const practiceScreenPath = resolve(process.cwd(), 'app/(tabs)/practice.tsx');
const candidateStationPath = resolve(process.cwd(), 'app/practice/mmi-station.tsx');
const rubricChecklistPath = resolve(process.cwd(), 'src/components/mmi/RubricChecklist.tsx');
const legacySessionPath = resolve(process.cwd(), 'app/practice/session.tsx');
const browserSpeechMigrationPath = resolve(
  process.cwd(),
  'supabase/migrations/20260831000000_candidate_mmi_browser_speech.sql',
);
const singleStationMigrationPath = resolve(
  process.cwd(),
  'supabase/migrations/20260904000000_single_mmi_station.sql',
);

function readCandidateStationRoute(): string {
  expect(existsSync(candidateStationPath), 'Candidate MMI station route must exist behind the feature gate.').toBe(true);
  return readFileSync(candidateStationPath, 'utf8');
}

function readBrowserSpeechMigration(): string {
  expect(
    existsSync(browserSpeechMigrationPath),
    'Browser-speech persistence must be introduced through its own forward migration.',
  ).toBe(true);
  return readFileSync(browserSpeechMigrationPath, 'utf8');
}

function readSingleStationMigration(): string {
  return readFileSync(singleStationMigrationPath, 'utf8');
}

describe('single MMI station route contract', () => {
  it('exposes one neutral 11-minute station instead of competing flat-question modes', () => {
    const practiceSource = readFileSync(practiceScreenPath, 'utf8');

    expect(practiceSource).toContain('/practice/mmi-station');
    expect(practiceSource).toContain('11-minute MMI station');
    expect(practiceSource).not.toMatch(/isNormalizedMmiStationEnabled|candidateEnabled|app_config/);
    expect(practiceSource).not.toMatch(/Free practice|Timed practice|getRandomQuestion|startSession|\/practice\/session/);
  });

  it('separates target-university and repository-wide complete-station practice choices', () => {
    const practiceSource = readFileSync(practiceScreenPath, 'utf8');

    expect(practiceSource).toMatch(/practiceOptions/);
    expect(practiceSource).toMatch(/complete 11-minute stations/);
    expect(practiceSource).toMatch(/All-university practice/);
    expect(practiceSource).toMatch(/open\('target'\)/);
    expect(practiceSource).toMatch(/open\('all'\)/);
    expect(practiceSource).toMatch(/university target/i);
  });

  it('opens an owned saved MMI result without starting provider scoring again', () => {
    const routeSource = readCandidateStationRoute();
    const progressSource = readFileSync(resolve(process.cwd(), 'app/(tabs)/progress.tsx'), 'utf8');

    expect(routeSource).toMatch(/result\(sessionId\)/);
    expect(routeSource).toMatch(/resultOnly/);
    expect(progressSource).toMatch(/useAccountFocusedResource/);
    expect(progressSource).toMatch(/accountId, api\.history/);
    expect(progressSource).toMatch(/domainAttainment/);
    expect(progressSource).not.toMatch(/mock_sessions|dimensionAverages|RadarChart|recentSessions/);
  });

  it('opens the station without a product flag and retires the legacy response route', () => {
    const routeSource = readCandidateStationRoute();
    const legacySessionSource = readFileSync(legacySessionPath, 'utf8');

    expect(routeSource).not.toMatch(/isNormalizedMmiStationEnabled|feature_disabled|candidate station/i);
    expect(legacySessionSource).toContain("router.replace('/(tabs)/practice')");
  });

  it('uses runner restore for a session URL and start only when the session ID is absent', () => {
    const routeSource = readCandidateStationRoute();

    expect(routeSource).toMatch(/useLocalSearchParams/);
    expect(routeSource).toMatch(/runner\(\)\.restore\(sessionId\)/);
    expect(routeSource).toMatch(/runner\(\)\.start\(scope\)/);
    expect(routeSource).toMatch(/router\.replace\([\s\S]*sessionId/);
  });

  it('renders only the current trusted phase content and exact 60/120 timing boundaries', () => {
    const routeSource = readCandidateStationRoute();

    expect(routeSource).toMatch(/scenarioText/);
    expect(routeSource).toMatch(/promptText/);
    expect(routeSource).toMatch(/promptOrder/);
    expect(routeSource).toMatch(/60/);
    expect(routeSource).toMatch(/120/);
    expect(routeSource).not.toMatch(/futurePrompts|promptText[s]?\s*\.map|subQuestions|questionText[s]?\s*\.map/i);
  });

  it('offers a no-timer microphone preflight before a new station starts', () => {
    const routeSource = readCandidateStationRoute();

    expect(routeSource).toMatch(/Test microphone/);
    expect(routeSource).toMatch(/Cancel microphone test/);
    expect(routeSource).toMatch(/Start station/);
    expect(routeSource).toMatch(/Browser speech service/);
    expect(routeSource).toMatch(/store no raw\s+audio/i);
    expect(routeSource).toMatch(/finalized transcript text is deleted/i);
    expect(routeSource).toMatch(/immediately after successful scoring/i);
    expect(routeSource).toMatch(/within 24 hours/i);
    expect(routeSource).toMatch(/provider may process audio under its own terms/i);
    expect(routeSource).toMatch(/active_session_scope_mismatch/);
    expect(routeSource).toMatch(/active_session_scope_mismatch'\s*\? error\.message/);
    expect(routeSource).toMatch(/startStation/);
    expect(routeSource).toMatch(/speechPort\(\)\.preflight/);
  });

  it('composes editable browser speech with checkpointing and deadline freeze', () => {
    const routeSource = readCandidateStationRoute();

    expect(routeSource).toMatch(/TextInput/);
    expect(routeSource).toMatch(/accessibilityLabel="Your response transcript"/);
    expect(routeSource).toMatch(/CANDIDATE_MMI_TRANSCRIPT_MAX_CODE_POINTS/);
    expect(routeSource).toMatch(/createBrowserSpeechPort/);
    expect(routeSource).toMatch(/createTranscriptState/);
    expect(routeSource).toMatch(/reduceTranscript/);
    expect(routeSource).toMatch(/Resume microphone/);
    expect(routeSource).toMatch(/Pause microphone/);
    expect(routeSource).toMatch(/Manual typing remains available/);
    expect(routeSource).toMatch(/runner\(\)[\s\S]*?\.checkpoint/);
    expect(routeSource).toMatch(/2_000/);
    expect(routeSource).toMatch(/visibilitychange/);
    expect(routeSource).toMatch(/pagehide/);
    expect(routeSource).toMatch(/type: 'freeze'/);
    expect(routeSource).toMatch(/(?:speechPort\(\)|currentSpeechPort)\.stop/);
  });

  it('uses retry-stable finalization identities and routes transcripts through the runner boundary', () => {
    const routeSource = readCandidateStationRoute();

    expect(routeSource).toMatch(/sessionStorage/);
    expect(routeSource).toMatch(/candidate-mmi-finalization:/);
    expect(routeSource).toMatch(/crypto/);
    expect(routeSource).toMatch(/randomUUID/);
    expect(routeSource).toMatch(/completeCurrentResponse\(\{ transcript: pendingCompletion\.transcript, finalizationKey \}\)/);
    expect(routeSource).toMatch(/pendingResponseCompletionRef/);
    expect(routeSource).toMatch(/previousCompletion\?\.phaseKey === key/);
    expect(routeSource).toMatch(/originalAction = pending\?\.action \?\? action/);
    expect(routeSource).toMatch(/originalTranscript = pending\?\.transcript \?\? submittedTranscript/);
    expect(routeSource).toMatch(/pending\?\.finalizationKey \?\? finalizationKeyForResponse/);
    expect(routeSource).toMatch(/deadlineReached = secondsRemaining\(anchorRef\.current\) === 0/);
    expect(routeSource).toMatch(/originalAction === 'timer' \|\| deadlineReached/);
    expect(routeSource).not.toMatch(/api\(\)\.finalize\([^)]*transcript/);
  });

  it('starts all AI scoring only after the full station and offers a retry', () => {
    const routeSource = readCandidateStationRoute();
    const advanceExpiredPhaseSource = routeSource.match(
      /const advanceExpiredPhase[\s\S]*?\n  }, \[[^\]]*\]\);/,
    )?.[0];

    expect(routeSource).toMatch(/createCandidateMmiScoringApi/);
    expect(advanceExpiredPhaseSource).toBeTruthy();
    expect(advanceExpiredPhaseSource).not.toContain('scoreCandidateResponse');
    expect(routeSource).toMatch(/scoreCompletedStation/);
    expect(routeSource).toMatch(/\[1, 2, 3, 4, 5\]/);
    expect(routeSource).toMatch(/Retry AI scoring/);
    expect(routeSource).toMatch(/AI evaluation in progress/);
    expect(routeSource).toMatch(/AI scoring could not complete/);
    expect(routeSource).toMatch(/\.feedback\(/);
    expect(routeSource).toMatch(/3_000/);
    expect(routeSource).toMatch(/60_000/);
    expect(routeSource).toMatch(/Question \{item\.promptOrder\} · \{assessment\.questionScorePct\}%/);
    expect(routeSource).toMatch(/Covered/);
    expect(routeSource).toMatch(/Next time/);
    expect(routeSource).toMatch(/Legacy score/);
    expect(routeSource).toMatch(/temporary transcript expired/i);
    expect(routeSource).toMatch(/Start a new station to try this question again/);
    expect(routeSource).not.toMatch(/Overall score/);
    expect(routeSource).not.toMatch(/Improvement tip/);
    expect(routeSource).not.toMatch(/Transcript-only feedback/);
    expect(routeSource).not.toMatch(/dimensions|RadarChart|evidence/);
    expect(routeSource).not.toMatch(/accent evaluation|speaking pace|eye contact|body language/i);
  });

  it('renders read-only graduated marks and evidence, with checkboxes only for historical binary results', () => {
    const checklistSource = readFileSync(rubricChecklistPath, 'utf8');

    expect(checklistSource).toContain("const graduated = 'performanceLevel' in criterion");
    expect(checklistSource).toContain("accessibilityRole={graduated ? undefined : 'checkbox'}");
    expect(checklistSource).toContain('accessibilityState={graduated ? undefined : { checked: level === 4 }}');
    expect(checklistSource).toMatch(/criterion\.bulletText/);
    expect(checklistSource).toMatch(/criterion\.weightPct/);
    expect(checklistSource).toContain('criterionMarks(criterion)');
    expect(checklistSource).toContain('MMI_PERFORMANCE_LABELS[level]');
    expect(checklistSource).toContain('From your answer:');
    expect(checklistSource).toContain('criterion.evidenceQuote');
    expect(checklistSource).toContain('criterion.justification');
    expect(checklistSource).toContain('No supporting evidence identified in your answer.');
    expect(checklistSource).not.toMatch(/draftTranscript|finalizedTranscript|rawResponse|evidenceReference|TextInput|onPress|Touchable/);
  });

  it('contains no browser media capture or audio persistence surface and supports terminal leave behavior', () => {
    const routeSource = readCandidateStationRoute();

    expect(routeSource).toMatch(/completed/);
    expect(routeSource).toMatch(/abandoned/);
    expect(routeSource).toMatch(/runner\(\)\.leave\(\)/);
    expect(routeSource).not.toMatch(/MediaRecorder|camera|video|Blob|audioUrl|storage\.from|upload\(/i);
  });

  it('keeps browser-speech transcript persistence private, RPC-only, and free of media storage', () => {
    const sql = readBrowserSpeechMigration();
    const rlsStatements = sql.match(/ALTER TABLE[\s\S]*?ENABLE ROW LEVEL SECURITY;/gi) ?? [];
    const tableRevokeStatements = sql.match(/REVOKE ALL(?: PRIVILEGES)? ON TABLE[\s\S]*?;/gi) ?? [];
    const authenticatedGrantStatements = sql.match(/GRANT EXECUTE ON FUNCTION[\s\S]*?TO authenticated;/gi) ?? [];
    const serviceGrantStatements = sql.match(/GRANT EXECUTE ON FUNCTION[\s\S]*?TO service_role;/gi) ?? [];

    for (const table of [
      'candidate_mmi_station_prompt_snapshots',
      'candidate_mmi_station_response_drafts',
      'candidate_mmi_station_responses',
      'candidate_mmi_response_scoring_claims',
    ]) {
      expect(sql).toMatch(new RegExp(`CREATE TABLE public\\.${table}`, 'i'));
      expect(rlsStatements.some((statement) => statement.includes(`public.${table}`))).toBe(true);
      expect(tableRevokeStatements.some((statement) => statement.includes(`public.${table}`)
        && /FROM PUBLIC, anon, authenticated/i.test(statement))).toBe(true);
    }

    for (const functionName of [
      'checkpoint_candidate_mmi_station_response',
      'finalize_candidate_mmi_station_response',
      'get_candidate_mmi_station_feedback',
      'claim_candidate_mmi_response_scoring',
      'complete_candidate_mmi_response_scoring',
      'fail_candidate_mmi_response_scoring',
      'purge_expired_candidate_mmi_free_text',
    ]) {
      expect(sql).toMatch(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${functionName}\\s*\\(`, 'i'));
    }

    expect(sql).toMatch(/SET search_path = public, pg_temp/g);
    expect(sql.match(/SET search_path = public, pg_temp/g)?.length).toBeGreaterThanOrEqual(10);
    expect(sql).toMatch(/char_length\(transcript\) <= 12000/i);
    expect(sql).toMatch(/finalized_transcript[\s\S]*char_length\(finalized_transcript\) <= 12000/i);
    expect(sql).toMatch(/COALESCE\(v_draft\.transcript, ''\) ~ '\^\[\[:space:\]\]\*\$'/i);
    expect(sql).not.toMatch(/btrim\(COALESCE\(v_draft\.transcript, ''\)\) = ''/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.is_valid_candidate_mmi_public_assessment/i);
    expect(sql).toMatch(/is_valid_candidate_mmi_public_assessment\(public_assessment\)/i);
    expect(sql).toMatch(/p_user_id uuid[\s\S]*p_session_id uuid[\s\S]*p_prompt_order smallint[\s\S]*p_lease_token uuid/i);
    expect(sql).toMatch(/session\.user_id = p_user_id/i);
    expect(sql).toMatch(/'responseId', v_response\.id/i);
    expect(sql).toMatch(/'scoringContract', v_snapshot\.scoring_contract_snapshot/i);
    for (const signature of [
      'checkpoint_candidate_mmi_station_response\\(uuid, smallint, text, bigint\\)',
      'finalize_candidate_mmi_station_response\\(uuid, smallint, uuid\\)',
      'get_candidate_mmi_station_feedback\\(uuid\\)',
    ]) {
      expect(authenticatedGrantStatements.some((statement) => new RegExp(signature, 'i').test(statement))).toBe(true);
    }
    for (const signature of [
      'claim_candidate_mmi_response_scoring\\(uuid, uuid, smallint, uuid\\)',
      'purge_expired_candidate_mmi_free_text\\(timestamptz\\)',
    ]) {
      expect(serviceGrantStatements.some((statement) => new RegExp(signature, 'i').test(statement))).toBe(true);
    }
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.mmi_stations FROM PUBLIC, anon, authenticated, service_role/i);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.mmi_sub_questions FROM PUBLIC, anon, authenticated, service_role/i);
    expect(sql).not.toMatch(/audio|blob|bucket|storage|recorder/i);
  });

  it('uses PostgreSQL-valid individual RLS alterations for every private transcript table', () => {
    const sql = readBrowserSpeechMigration();

    for (const table of [
      'candidate_mmi_station_prompt_snapshots',
      'candidate_mmi_station_response_drafts',
      'candidate_mmi_station_responses',
      'candidate_mmi_response_scoring_claims',
    ]) {
      expect(sql).toMatch(new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY;`, 'i'));
    }
  });

  it('removes database release and approval gates without weakening RPC security', () => {
    const sql = readSingleStationMigration();

    expect(sql).toMatch(/DELETE FROM public\.app_config\s+WHERE key = 'normalized_mmi_station_enabled'/i);
    expect(sql).not.toMatch(/feature_disabled|clinician_reviewed|JOIN public\.mmi_scoring_rubrics/i);
    expect(sql).toMatch(/question\.question_text/i);
    expect(sql).toMatch(/question\.order_num/i);
    expect(sql.match(/SET search_path = public, pg_temp/g)?.length ?? 0).toBeGreaterThanOrEqual(8);
    expect(sql).toMatch(/auth\.uid\s*\(\s*\)/i);
    expect(sql).toMatch(/auth\.role\s*\(\s*\) IS DISTINCT FROM 'service_role'/i);
    expect(sql).toMatch(/candidate session is not owned by caller/i);
    expect(sql).toMatch(/REVOKE ALL PRIVILEGES ON TABLE[\s\S]*FROM PUBLIC, anon, authenticated/i);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.start_candidate_mmi_station_session\(\)[\s\S]*TO authenticated/i);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.claim_candidate_mmi_response_scoring\(uuid, uuid, smallint, uuid\)[\s\S]*TO service_role/i);
    expect(sql).toMatch(/interval '7 days'/i);
  });
});
