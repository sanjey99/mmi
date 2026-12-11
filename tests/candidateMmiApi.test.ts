import { describe, expect, it, vi } from 'vitest';
import {
  CandidateMmiApiError,
  createCandidateMmiApi,
  parseCandidateAssessment,
  type CandidateMmiCheckpoint,
  type CandidateMmiServerProjection,
} from '../src/features/candidateMmi/api';
import { createCandidateMmiRunner } from '../src/features/candidateMmi/runner';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const sessionId = '11111111-1111-4111-8111-111111111111';
const finalizationKey = '22222222-2222-4222-8222-222222222222';
const stationId = 'MMI_001';
const scenarioProjection = Object.freeze({
  sessionId,
  stationId,
  serverNow: '2026-08-26T00:00:30.000Z',
  phase: 'scenario' as const,
  phaseStartedAt: '2026-08-26T00:00:00.000Z',
  phaseEndsAt: '2026-08-26T00:01:00.000Z',
  scenarioText: 'SCENARIO_ONLY',
});
const responseProjection = Object.freeze({
  sessionId,
  stationId,
  serverNow: '2026-08-26T00:02:00.000Z',
  phase: 'response' as const,
  phaseStartedAt: '2026-08-26T00:01:00.000Z',
  phaseEndsAt: '2026-08-26T00:03:00.000Z',
  promptOrder: 1 as const,
  promptText: 'Q1_ONLY',
  draftTranscript: 'Manual draft',
  draftRevision: 3,
  responseStatus: 'open' as const,
});
const nextResponse = Object.freeze({
  ...responseProjection,
  serverNow: '2026-08-26T00:04:00.000Z',
  phaseStartedAt: '2026-08-26T00:03:00.000Z',
  phaseEndsAt: '2026-08-26T00:05:00.000Z',
  promptOrder: 2 as const,
  promptText: 'Synthetic next response prompt.',
});
const completedProjection = Object.freeze({
  sessionId,
  stationId,
  serverNow: '2026-08-26T00:11:00.000Z',
  phase: 'completed' as const,
  phaseStartedAt: '2026-08-26T00:11:00.000Z',
  phaseEndsAt: null,
});
const abandonedProjection = Object.freeze({
  sessionId,
  stationId,
  serverNow: '2026-08-26T00:01:20.000Z',
  phase: 'abandoned' as const,
  phaseStartedAt: '2026-08-26T00:01:10.000Z',
  phaseEndsAt: '2026-08-26T00:01:10.000Z',
});
const unsafeLegacyAssessment = Object.freeze({
  dimensions: {
    structure: {
      score: 4,
      applicable: true,
      evidence: 'Prioritised immediate safety.',
      improvement: null,
    },
    ethics: {
      score: 3,
      applicable: true,
      evidence: null,
      improvement: 'Name escalation triggers.',
    },
    communication: {
      score: null,
      applicable: false,
      evidence: null,
      improvement: null,
    },
    reflection: {
      score: null,
      applicable: false,
      evidence: null,
      improvement: null,
    },
    nhs_awareness: {
      score: null,
      applicable: false,
      evidence: null,
      improvement: null,
    },
  },
  overallPct: 70,
  strengths: ['clear-priorities'],
  improvements: ['explicit-safety-netting'],
  improvementTip: 'Name the escalation triggers explicitly.',
  rubricVersion: 1,
});
const legacyAssessment = Object.freeze({ overallPct: 70, rubricVersion: 1 });
const rubricAssessment = Object.freeze({
  schemaVersion: 3 as const,
  questionScorePct: 25,
  criteria: [
    { criterionId: 'CRIT_1', bulletText: 'Clarifies immediate risk', domain: 'safety', weightPct: 25, achieved: true },
    { criterionId: 'CRIT_2', bulletText: 'Protects confidentiality', domain: 'ethics', weightPct: 25, achieved: false },
    { criterionId: 'CRIT_3', bulletText: 'Escalates proportionately', domain: 'professionalism', weightPct: 25, achieved: false },
    { criterionId: 'CRIT_4', bulletText: 'Documents the action', domain: 'governance', weightPct: 25, achieved: false },
  ],
});
const noResponseRubricAssessment = Object.freeze({
  ...rubricAssessment,
  questionScorePct: 0,
  criteria: rubricAssessment.criteria.map((criterion) => ({ ...criterion, achieved: false })),
});
const levelRubricAssessment = Object.freeze({
  schemaVersion: 4 as const,
  questionScorePct: 43.75,
  criteria: rubricAssessment.criteria.map(({ achieved: _achieved, ...criterion }, index) => ({
    ...criterion,
    performanceLevel: [0, 1, 2, 4][index],
    evidenceQuote: index === 0 ? null : 'I would clarify the concern.',
    justification: index === 0 ? 'The answer did not address immediate risk.' : 'The answer identifies the action with detail appropriate to this level.',
  })),
});

function feedbackRows(firstAssessment: unknown, firstLegacy: boolean) {
  return [
    { promptOrder: 1, status: 'scored', legacy: firstLegacy, assessment: firstAssessment },
    ...[2, 3, 4, 5].map((promptOrder) => ({
      promptOrder,
      status: 'no_response',
      legacy: false,
      assessment: noResponseRubricAssessment,
    })),
  ];
}

type RpcResult = Readonly<{
  data: unknown;
  error: Readonly<{ code?: string; message?: string }> | null;
}>;
const rpcClient = (results: readonly RpcResult[]) => ({
  rpc: vi.fn().mockImplementation(async () => results[0]),
});
const checkpointResult = Object.freeze({
  sessionId,
  promptOrder: 1,
  draftRevision: 4,
  acceptedAt: '2026-08-26T00:02:20.000Z',
});
const finalizationResult = Object.freeze({
  sessionId,
  promptOrder: 1,
  responseState: 'response',
  finalizedAt: '2026-08-26T00:03:00.000Z',
  scoringStatus: 'pending',
});

describe('candidate MMI API transcript boundary', () => {
  it('requests university and category practice options and rejects widened or invalid counts', async () => {
    const options = Object.freeze({
      targetUniversity: 'Oxford',
      targetTag: 'oxford',
      targetCount: 115,
      allCount: 155,
      categories: [{ id: 'ethics', count: 91 }, { id: 'nhs', count: 30 }],
    });
    const client = rpcClient([{ data: options, error: null }]);
    await expect(createCandidateMmiApi(client).practiceOptions()).resolves.toEqual(options);
    expect(client.rpc).toHaveBeenCalledWith('get_candidate_mmi_practice_options_v2');

    for (const malformed of [
      { ...options, transcript: 'private' },
      { ...options, targetCount: -1 },
      { ...options, categories: [{ id: 'ethics', count: 0 }] },
      { ...options, categories: [{ id: 'Ethics', count: 1 }] },
      { ...options, categories: [{ id: 'ethics', count: 91 }, { id: 'ethics', count: 10 }] },
      { ...options, categories: [{ id: 'ethics', count: 156 }] },
      { ...options, allCount: 1.5 },
      { ...options, targetUniversity: 'x'.repeat(101) },
      { ...options, targetUniversity: null, targetTag: 'oxford' },
    ]) {
      await expect(
        createCandidateMmiApi(rpcClient([{ data: malformed, error: null }])).practiceOptions(),
      ).rejects.toMatchObject({ kind: 'invalid_response' });
    }
  });

  it('maps an active station with a different practice scope to an actionable error', async () => {
    const api = createCandidateMmiApi(rpcClient([{
      data: null,
      error: { code: 'P0001', message: 'candidate_mmi_active_session_scope_mismatch' },
    }]));

    await expect(api.start('target')).rejects.toMatchObject({
      kind: 'active_session_scope_mismatch',
      message: 'Finish or leave your active MMI station before switching practice pools.',
    });
  });

  it('distinguishes a required subscription from other access denials when starting practice', async () => {
    const api = createCandidateMmiApi(rpcClient([{
      data: null, error: { code: '42501', message: 'candidate_mmi_subscription_required' },
    }]));
    await expect(api.start('all')).rejects.toMatchObject({ kind: 'subscription_required' });
  });

  it('uses a scoped start without changing the existing session lifecycle calls', async () => {
    const client = rpcClient([{ data: scenarioProjection, error: null }]);
    await expect(createCandidateMmiApi(client).start('target')).resolves.toEqual(scenarioProjection);
    expect(client.rpc).toHaveBeenCalledWith(
      'start_candidate_mmi_station_session',
      { p_scope: 'target' },
    );
    await expect(createCandidateMmiApi(client).start('other' as never)).rejects.toMatchObject({
      kind: 'invalid_request',
    });
  });

  it('accepts a bounded admin-created station ID and rejects unsafe station IDs', async () => {
    const adminStationProjection = Object.freeze({
      ...scenarioProjection,
      stationId: 'ADMIN_station-01',
    });

    await expect(
      createCandidateMmiApi(rpcClient([{ data: adminStationProjection, error: null }])).start('all'),
    ).resolves.toEqual(adminStationProjection);

    for (const stationId of ['-unsafe', 'unsafe/slash', 'x'.repeat(101)]) {
      await expect(
        createCandidateMmiApi(rpcClient([{
          data: { ...scenarioProjection, stationId },
          error: null,
        }])).start('all'),
      ).rejects.toMatchObject({ kind: 'invalid_response' });
    }
  });

  it('accepts only owned structured results and history without answer content', async () => {
    const result = Object.freeze({
      sessionId,
      stationId,
      status: 'completed' as const,
      overallPct: 20,
      feedback: feedbackRows(rubricAssessment, false),
    });
    const history = Object.freeze([{
      sessionId,
      stationId,
      scope: 'target' as const,
      targetUniversity: 'Oxford',
      startedAt: '2026-08-26T00:00:00.000Z',
      completedAt: '2026-08-26T00:11:00.000Z',
      status: 'completed' as const,
      overallPct: 20,
      domainAttainment: [{ domain: 'safety', achieved: 1, total: 1, pct: 100 }],
    }]);
    const client = rpcClient([{ data: result, error: null }]);
    const api = createCandidateMmiApi(client);
    await expect(api.result(sessionId)).resolves.toEqual(result);
    client.rpc.mockResolvedValueOnce({ data: history, error: null });
    await expect(api.history()).resolves.toEqual(history);
    expect(client.rpc).toHaveBeenNthCalledWith(
      1,
      'get_candidate_mmi_station_result',
      { p_session_id: sessionId },
    );
    expect(client.rpc).toHaveBeenNthCalledWith(
      2,
      'list_candidate_mmi_history',
      { p_limit: 20 },
    );

    for (const malformed of [
      { ...result, feedback: [...result.feedback, result.feedback[0]] },
      { ...result, overallPct: 101 },
      { ...result, answer: 'private' },
      [{ ...history[0], domainAttainment: [{ ...history[0].domainAttainment[0], transcript: 'private' }] }],
      [{ ...history[0], domainAttainment: [{ ...history[0].domainAttainment[0], pct: 100.1 }] }],
    ]) {
      const response = Array.isArray(malformed)
        ? createCandidateMmiApi(rpcClient([{ data: malformed, error: null }])).history()
        : createCandidateMmiApi(rpcClient([{ data: malformed, error: null }])).result(sessionId);
      await expect(response).rejects.toMatchObject({ kind: 'invalid_response' });
    }

    await expect(
      createCandidateMmiApi(rpcClient([{ data: { ...result, sessionId: finalizationKey }, error: null }])).result(sessionId),
    ).rejects.toMatchObject({ kind: 'invalid_response' });

    await expect(
      createCandidateMmiApi(rpcClient([{
        data: { ...result, status: 'completed', overallPct: 20, feedback: feedbackRows(legacyAssessment, true) },
        error: null,
      }])).result(sessionId),
    ).rejects.toMatchObject({ kind: 'invalid_response' });

    await expect(
      createCandidateMmiApi(rpcClient([{
        data: { ...result, status: 'awaiting_scoring', overallPct: null, feedback: feedbackRows(legacyAssessment, true) },
        error: null,
      }])).result(sessionId),
    ).resolves.toMatchObject({ status: 'awaiting_scoring', overallPct: null });
  });

  it('accepts only the exact schema-v3 public rubric projection', () => {
    expect(parseCandidateAssessment(rubricAssessment)).toEqual(rubricAssessment);

    for (const malformed of [
      { ...rubricAssessment, evidence: 'private' },
      { ...rubricAssessment, criteria: [...rubricAssessment.criteria, { ...rubricAssessment.criteria[0], criterionId: 'CRIT_1' }] },
      { ...rubricAssessment, criteria: rubricAssessment.criteria.map((criterion, index) => index === 3 ? { ...criterion, weightPct: 24 } : criterion) },
      { ...rubricAssessment, questionScorePct: 50 },
      { ...rubricAssessment, criteria: rubricAssessment.criteria.map((criterion, index) => index === 0 ? { ...criterion, criterionId: 'x'.repeat(101) } : criterion) },
      { ...rubricAssessment, criteria: rubricAssessment.criteria.map((criterion, index) => index === 0 ? { ...criterion, domain: 'x'.repeat(101) } : criterion) },
      { ...rubricAssessment, criteria: rubricAssessment.criteria.map((criterion, index) => index === 0 ? { ...criterion, bulletText: 'x'.repeat(2_001) } : criterion) },
    ]) expect(() => parseCandidateAssessment(malformed)).toThrow('Candidate MMI response is invalid.');

    expect(parseCandidateAssessment({
      ...rubricAssessment,
      criteria: rubricAssessment.criteria.map((criterion, index) => index === 0 ? { ...criterion, bulletText: 'x'.repeat(2_000) } : criterion),
    }).criteria[0]?.bulletText).toHaveLength(2_000);
  });

  it('accepts five-level weighted scoring and bounded evidence while preserving historical results', async () => {
    expect(parseCandidateAssessment(levelRubricAssessment)).toEqual(levelRubricAssessment);
    const mixedHistoryResult = {
      sessionId, stationId, status: 'completed', overallPct: 13.75,
      feedback: feedbackRows(levelRubricAssessment, false).map((row, index) => index === 1
        ? { ...row, status: 'scored', assessment: rubricAssessment }
        : row),
    };
    await expect(createCandidateMmiApi(rpcClient([{ data: mixedHistoryResult, error: null }])).result(sessionId))
      .resolves.toEqual(mixedHistoryResult);
    const bounded = {
      ...levelRubricAssessment,
      criteria: levelRubricAssessment.criteria.map((criterion, index) => index === 1
        ? { ...criterion, evidenceQuote: '😀'.repeat(300), justification: '😀'.repeat(600) }
        : criterion),
    };
    expect(parseCandidateAssessment(bounded)).toEqual(bounded);
  });

  it('rejects malformed five-level scores, missing evidence, and widened candidate feedback', () => {
    const changeFirst = (fields: Record<string, unknown>) => ({
      ...levelRubricAssessment,
      criteria: levelRubricAssessment.criteria.map((criterion, index) => index === 1 ? { ...criterion, ...fields } : criterion),
    });
    for (const malformed of [
      ...[-1, 0.5, 5, Number.NaN, Number.POSITIVE_INFINITY, '2', null].map((performanceLevel) => changeFirst({ performanceLevel })),
      changeFirst({ evidenceQuote: null }), changeFirst({ evidenceQuote: '' }),
      changeFirst({ evidenceQuote: '😀'.repeat(301) }),
      changeFirst({ justification: '' }), changeFirst({ justification: '  ' }),
      changeFirst({ justification: '😀'.repeat(601) }), changeFirst({ justification: null }),
      changeFirst({ achieved: true }), changeFirst({ evidenceReference: { start: 0, end: 1 } }),
      changeFirst({ weightPct: 20 }),
      { ...levelRubricAssessment, questionScorePct: 100 },
      { ...levelRubricAssessment, transcript: 'The full answer' },
    ]) expect(() => parseCandidateAssessment(malformed)).toThrow('Candidate MMI response is invalid.');
  });

  it('accepts fractional domain attainment and rejects inconsistent or non-finite totals', async () => {
    const history = [{
      sessionId, stationId, scope: 'all', targetUniversity: null,
      startedAt: '2026-08-26T00:00:00.000Z', completedAt: '2026-08-26T00:11:00.000Z',
      status: 'completed', overallPct: 43.75,
      domainAttainment: [{ domain: 'safety', achieved: 1.75, total: 4, pct: 43.75 }],
    }];
    await expect(createCandidateMmiApi(rpcClient([{ data: history, error: null }])).history()).resolves.toEqual(history);
    for (const fields of [
      { achieved: -0.25 }, { achieved: 4.25 }, { achieved: Number.NaN },
      { achieved: Number.POSITIVE_INFINITY }, { total: 4.5 }, { pct: 50 },
    ]) {
      const malformed = [{ ...history[0], domainAttainment: [{ ...history[0].domainAttainment[0], ...fields }] }];
      await expect(createCandidateMmiApi(rpcClient([{ data: malformed, error: null }])).history())
        .rejects.toMatchObject({ kind: 'invalid_response' });
    }
  });

  it('accepts exact scenario and terminal projections, including PostgreSQL ISO offsets', async () => {
    const offsetScenario = {
      ...scenarioProjection,
      serverNow: '2026-08-26T01:00:30.804316+01:00',
      phaseStartedAt: '2026-08-26T01:00:00.804316+01:00',
      phaseEndsAt: '2026-08-26T01:01:00.804316+01:00',
    };
    for (const projection of [
      scenarioProjection,
      offsetScenario,
      completedProjection,
      abandonedProjection,
    ]) {
      await expect(
        createCandidateMmiApi(
          rpcClient([{ data: projection, error: null }]),
        ).start(),
      ).resolves.toEqual(projection);
    }
  });

  it('accepts only a current response projection with its exact draft fields and Unicode code-point cap', async () => {
    const api = createCandidateMmiApi(
      rpcClient([{ data: responseProjection, error: null }]),
    );
    await expect(api.start()).resolves.toEqual(responseProjection);
    for (const malformed of [
      { ...responseProjection, draftTranscript: undefined },
      { ...responseProjection, draftRevision: -1 },
      { ...responseProjection, responseStatus: 'closed' },
      { ...responseProjection, rubric: 'private' },
      { ...responseProjection, draftTranscript: 'x'.repeat(12_001) },
      { ...responseProjection, draftTranscript: '😀'.repeat(12_001) },
    ])
      await expect(
        createCandidateMmiApi(
          rpcClient([{ data: malformed, error: null }]),
        ).start(),
      ).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('rejects malformed projections and assessor or future fields', async () => {
    for (const malformed of [
      { ...responseProjection, futurePrompts: ['private'] },
      { ...responseProjection, rubric: 'private' },
      { ...responseProjection, scenarioText: 'SCENARIO_ONLY' },
      { ...responseProjection, promptText: ['current', 'future'] },
      { ...responseProjection, serverNow: responseProjection.phaseEndsAt },
      { ...scenarioProjection, promptText: 'Q1_ONLY' },
      { ...scenarioProjection, phaseEndsAt: '2026-08-26T00:00:59.000Z' },
      { ...abandonedProjection, phaseEndsAt: '2026-08-26T00:01:11.000Z' },
    ]) {
      await expect(
        createCandidateMmiApi(
          rpcClient([{ data: malformed, error: null }]),
        ).start(),
      ).rejects.toMatchObject({ kind: 'invalid_response' });
    }
  });

  it('calls and parses exact checkpoint and finalization contracts without sending transcript on finalization', async () => {
    const client = rpcClient([{ data: checkpointResult, error: null }]);
    const api = createCandidateMmiApi(client);
    await expect(
      api.checkpoint(sessionId, 1, 'Manual draft', 4),
    ).resolves.toEqual(checkpointResult);
    client.rpc.mockResolvedValueOnce({ data: finalizationResult, error: null });
    await expect(api.finalize(sessionId, 1, finalizationKey)).resolves.toEqual(
      finalizationResult,
    );
    expect(client.rpc).toHaveBeenNthCalledWith(
      1,
      'checkpoint_candidate_mmi_station_response',
      {
        p_session_id: sessionId,
        p_prompt_order: 1,
        p_transcript: 'Manual draft',
        p_client_revision: 4,
      },
    );
    expect(client.rpc).toHaveBeenNthCalledWith(
      2,
      'finalize_candidate_mmi_station_response',
      {
        p_session_id: sessionId,
        p_prompt_order: 1,
        p_finalization_key: finalizationKey,
      },
    );
  });

  it('rejects invalid checkpoint/finalization input and mismatched or expanded RPC results fail closed', async () => {
    const api = createCandidateMmiApi(
      rpcClient([{ data: checkpointResult, error: null }]),
    );
    for (const [candidateSessionId, promptOrder, transcript, revision] of [
      [sessionId, 1, 'x'.repeat(12_001), 1],
      ['not-a-uuid', 1, 'draft', 1],
      [sessionId, 6, 'draft', 1],
      [sessionId, 1, 'draft', -1],
    ] as const) {
      await expect(
        api.checkpoint(
          candidateSessionId,
          promptOrder as 1 | 2 | 3 | 4 | 5,
          transcript,
          revision,
        ),
      ).rejects.toMatchObject({ kind: 'invalid_request' });
    }
    await expect(
      api.finalize(sessionId, 1, 'not-a-uuid'),
    ).rejects.toMatchObject({ kind: 'invalid_request' });
    await expect(
      createCandidateMmiApi(
        rpcClient([
          { data: { ...checkpointResult, draftRevision: 5 }, error: null },
        ]),
      ).checkpoint(sessionId, 1, 'draft', 4),
    ).rejects.toMatchObject({ kind: 'invalid_response' });
    await expect(
      createCandidateMmiApi(
        rpcClient([
          {
            data: { ...finalizationResult, transcript: 'private' },
            error: null,
          },
        ]),
      ).finalize(sessionId, 1, finalizationKey),
    ).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('parses exactly five ordered feedback rows and rejects private/provider fields recursively', async () => {
    const feedback = feedbackRows(legacyAssessment, true);
    await expect(
      createCandidateMmiApi(
        rpcClient([{ data: feedback, error: null }]),
      ).feedback(sessionId),
    ).resolves.toEqual(feedback);
    const malformed = [
      feedback.slice(0, 4),
      [
        {
          ...feedback[0],
          assessment: { ...legacyAssessment, providerReasoning: 'private' },
        },
        ...feedback.slice(1),
      ],
      [
        {
          ...feedback[0],
          assessment: {
            ...unsafeLegacyAssessment,
          },
        },
        ...feedback.slice(1),
      ],
      [
        { ...feedback[0], status: 'scored', assessment: null },
        ...feedback.slice(1),
      ],
    ];
    for (const value of malformed)
      await expect(
        createCandidateMmiApi(
          rpcClient([{ data: value, error: null }]),
        ).feedback(sessionId),
      ).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('accepts a labelled legacy score but rejects legacy narrative and evidence fields', async () => {
    const feedback = feedbackRows({ ...legacyAssessment, overallPct: 70.1 }, true);
    await expect(
      createCandidateMmiApi(
        rpcClient([{ data: feedback, error: null }]),
      ).feedback(sessionId),
    ).resolves.toEqual(feedback);
    await expect(
      createCandidateMmiApi(rpcClient([{ data: feedbackRows(unsafeLegacyAssessment, true), error: null }])).feedback(sessionId),
    ).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('accepts only a hydrated schema-v3 assessment when legacy is false', async () => {
    const rubric = rubricAssessment;
    const feedback = feedbackRows(rubric, false);
    await expect(createCandidateMmiApi(rpcClient([{ data: feedback, error: null }])).feedback(sessionId)).resolves.toEqual(feedback);
    await expect(createCandidateMmiApi(rpcClient([{ data: [{ ...feedback[0], legacy: true }, ...feedback.slice(1)], error: null }])).feedback(sessionId)).rejects.toMatchObject({ kind: 'invalid_response' });
  });

  it('rejects assessment values the public contract forbids', async () => {
    const invalidAssessments = [
      { ...legacyAssessment, overallPct: 100.1 },
      { ...legacyAssessment, rubricVersion: 0 },
      unsafeLegacyAssessment,
    ];
    for (const invalidAssessment of invalidAssessments) {
      const feedback = feedbackRows(invalidAssessment, false);
      await expect(
        createCandidateMmiApi(
          rpcClient([{ data: feedback, error: null }]),
        ).feedback(sessionId),
      ).rejects.toMatchObject({ kind: 'invalid_response' });
    }
  });

  it('maps only exact safe error states without echoing server data', async () => {
    for (const [message, kind] of [
      ['candidate_response_not_open', 'response_closed'],
      ['candidate_response_deadline_not_reached', 'response_not_closed'],
      ['candidate_feedback_not_ready', 'response_not_closed'],
      ['stale_candidate_mmi_checkpoint', 'in_progress'],
    ] as const) {
      await expect(
        createCandidateMmiApi(
          rpcClient([
            {
              data: { transcript: 'private' },
              error: { code: 'P0001', message },
            },
          ]),
        ).start(),
      ).rejects.toMatchObject({ kind });
    }
    await expect(
      createCandidateMmiApi(
        rpcClient([
          { data: {}, error: { code: 'P0001', message: 'private detail' } },
        ]),
      ).start(),
    ).rejects.toThrow('Candidate MMI is unavailable.');
  });

  it('preserves exact start, refresh, and abandon RPC boundaries', async () => {
    const client = rpcClient([{ data: scenarioProjection, error: null }]);
    const api = createCandidateMmiApi(client);
    await api.start();
    client.rpc.mockResolvedValueOnce({ data: responseProjection, error: null });
    await api.refresh(sessionId);
    client.rpc.mockResolvedValueOnce({ data: null, error: null });
    await api.abandon(sessionId);
    expect(client.rpc).toHaveBeenNthCalledWith(
      1,
      'start_candidate_mmi_station_session',
    );
    expect(client.rpc).toHaveBeenNthCalledWith(
      2,
      'get_candidate_mmi_station_session',
      { p_session_id: sessionId },
    );
    expect(client.rpc).toHaveBeenNthCalledWith(
      3,
      'abandon_candidate_mmi_station_session',
      { p_session_id: sessionId },
    );
  });
});

describe('candidate MMI runner finalization boundary', () => {
  function apiFixture() {
    return {
      start: vi.fn().mockResolvedValue(responseProjection),
      refresh: vi.fn().mockResolvedValue(responseProjection),
      checkpoint: vi.fn().mockResolvedValue(checkpointResult),
      finalize: vi.fn().mockResolvedValue(finalizationResult),
      abandon: vi.fn().mockResolvedValue(undefined),
    };
  }

  it('checkpoints only the current response and shares identical in-flight/accepted work without old acknowledgement saving a newer edit', async () => {
    const api = apiFixture();
    const checkpointResolvers: Array<(value: CandidateMmiCheckpoint) => void> =
      [];
    api.checkpoint.mockImplementation(
      () =>
        new Promise((resolve) => {
          checkpointResolvers.push(resolve);
        }),
    );
    const runner = createCandidateMmiRunner(api);
    await runner.start();
    const first = runner.checkpoint({ transcript: 'A', revision: 4 });
    const duplicate = runner.checkpoint({ transcript: 'A', revision: 4 });
    expect(first).toBe(duplicate);
    const later = runner.checkpoint({ transcript: 'B', revision: 5 });
    checkpointResolvers[0]!(checkpointResult);
    checkpointResolvers[1]!({ ...checkpointResult, draftRevision: 5 });
    await first;
    await later;
    await runner.checkpoint({ transcript: 'B', revision: 5 });
    expect(api.checkpoint).toHaveBeenCalledTimes(2);
  });

  it('finalizes once before refresh, shares same-key work, and never advances after a failed finalization', async () => {
    const api = apiFixture();
    api.refresh.mockResolvedValue(nextResponse);
    const runner = createCandidateMmiRunner(api);
    await runner.start();
    await expect(
      Promise.all([
        runner.expireCurrentPhase(finalizationKey),
        runner.expireCurrentPhase(finalizationKey),
      ]),
    ).resolves.toEqual([nextResponse, nextResponse]);
    expect(api.finalize).toHaveBeenCalledExactlyOnceWith(
      sessionId,
      1,
      finalizationKey,
    );
    expect(api.finalize.mock.invocationCallOrder[0]).toBeLessThan(
      api.refresh.mock.invocationCallOrder[0],
    );
    const failing = apiFixture();
    failing.finalize.mockRejectedValueOnce(
      new CandidateMmiApiError('unavailable'),
    );
    const retryRunner = createCandidateMmiRunner(failing);
    await retryRunner.start();
    await expect(
      retryRunner.expireCurrentPhase(finalizationKey),
    ).rejects.toMatchObject({ kind: 'unavailable' });
    expect(failing.refresh).not.toHaveBeenCalled();
    await expect(
      retryRunner.expireCurrentPhase(finalizationKey),
    ).resolves.toEqual(responseProjection);
    expect(failing.finalize).toHaveBeenCalledTimes(2);
  });

  it('saves the exact early-submit transcript before finalizing and advancing', async () => {
    const api = apiFixture();
    api.refresh.mockResolvedValue(nextResponse);
    const runner = createCandidateMmiRunner(api);
    await runner.start();

    await expect(runner.completeCurrentResponse({
      transcript: 'Submitted before the timer ended',
      finalizationKey,
    })).resolves.toEqual(nextResponse);

    expect(api.checkpoint).toHaveBeenCalledExactlyOnceWith(
      sessionId,
      1,
      'Submitted before the timer ended',
      4,
    );
    expect(api.finalize).toHaveBeenCalledExactlyOnceWith(sessionId, 1, finalizationKey);
    expect(api.checkpoint.mock.invocationCallOrder[0]).toBeLessThan(
      api.finalize.mock.invocationCallOrder[0],
    );
    expect(api.finalize.mock.invocationCallOrder[0]).toBeLessThan(
      api.refresh.mock.invocationCallOrder[0],
    );
  });

  it('persists an intentional blank when skipping and shares duplicate completion work', async () => {
    const api = apiFixture();
    api.refresh.mockResolvedValue(nextResponse);
    const runner = createCandidateMmiRunner(api);
    await runner.start();

    const first = runner.completeCurrentResponse({ transcript: '', finalizationKey });
    const duplicate = runner.completeCurrentResponse({ transcript: '', finalizationKey });
    expect(first).toBe(duplicate);
    await expect(Promise.all([first, duplicate])).resolves.toEqual([
      nextResponse,
      nextResponse,
    ]);

    expect(api.checkpoint).toHaveBeenCalledExactlyOnceWith(sessionId, 1, '', 4);
    expect(api.finalize).toHaveBeenCalledTimes(1);
    expect(api.refresh).toHaveBeenCalledTimes(1);
  });

  it('refreshes scenario expiry without finalization and abandons once', async () => {
    const api = apiFixture();
    api.start.mockResolvedValue(scenarioProjection);
    const runner = createCandidateMmiRunner(api);
    await runner.start();
    await expect(runner.expireCurrentPhase(finalizationKey)).resolves.toEqual(
      responseProjection,
    );
    expect(api.finalize).not.toHaveBeenCalled();
    await runner.leave();
    await runner.leave();
    expect(api.abandon).toHaveBeenCalledExactlyOnceWith(sessionId);
  });

  it('allows a failed leave request to be retried', async () => {
    const api = apiFixture();
    api.abandon.mockRejectedValueOnce(new Error('temporary network failure'));
    const runner = createCandidateMmiRunner(api);
    await runner.start();

    await expect(runner.leave()).rejects.toThrow('temporary network failure');
    await expect(runner.leave()).resolves.toBeUndefined();

    expect(api.abandon).toHaveBeenCalledTimes(2);
  });

  it('restores through refresh and accepts the server completed transition', async () => {
    const api = apiFixture();
    api.refresh
      .mockResolvedValueOnce(responseProjection)
      .mockResolvedValueOnce(completedProjection);
    const runner = createCandidateMmiRunner(api);
    await expect(runner.restore(sessionId)).resolves.toEqual(
      responseProjection,
    );
    await expect(runner.refresh()).resolves.toEqual(completedProjection);
    expect(api.start).not.toHaveBeenCalled();
    expect(api.refresh).toHaveBeenNthCalledWith(1, sessionId);
    expect(api.refresh).toHaveBeenNthCalledWith(2, sessionId);
  });

  it('does not let an older same-identity refresh overwrite a newer result', async () => {
    const api = apiFixture();
    let resolveFirstRefresh:
      | ((value: CandidateMmiServerProjection) => void)
      | undefined;
    let resolveSecondRefresh:
      | ((value: CandidateMmiServerProjection) => void)
      | undefined;
    api.refresh
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirstRefresh = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecondRefresh = resolve;
          }),
      );
    api.start.mockResolvedValue(responseProjection);
    const runner = createCandidateMmiRunner(api);
    await runner.start();
    const first = runner.refresh();
    const second = runner.refresh();
    const newer = {
      ...responseProjection,
      serverNow: '2026-08-26T00:02:30.000Z',
      draftTranscript: 'newer',
      draftRevision: 4,
    };
    resolveSecondRefresh!(newer);
    await expect(second).resolves.toEqual(newer);
    resolveFirstRefresh!({
      ...responseProjection,
      draftTranscript: 'stale',
      draftRevision: 1,
    });
    await expect(first).resolves.toEqual(newer);
  });

  it('rejects a checkpoint outside a current response', async () => {
    const api = apiFixture();
    api.start.mockResolvedValue(scenarioProjection);
    const runner = createCandidateMmiRunner(api);
    await runner.start();
    await expect(
      runner.checkpoint({ transcript: 'draft', revision: 1 }),
    ).rejects.toMatchObject({ kind: 'response_closed' });
  });

  it('uses a capability-checked finalization key path in the route', () => {
    const route = readFileSync(
      resolve(process.cwd(), 'app/practice/mmi-station.tsx'),
      'utf8',
    );
    expect(route).toContain('function createFinalizationKey');
    expect(route).toContain('globalThis.crypto');
    expect(route).toContain("typeof capability?.randomUUID !== 'function'");
    expect(route).not.toContain('crypto.randomUUID()');
  });

  it('releases only its own expiry guard after a failed finalization attempt', () => {
    const route = readFileSync(
      resolve(process.cwd(), 'app/practice/mmi-station.tsx'),
      'utf8',
    );
    expect(route).toContain(
      'if (expiringPhaseRef.current === key) expiringPhaseRef.current = null;',
    );
    expect(route).toMatch(
      /\.catch\(\(\) => \{[\s\S]*expiringPhaseRef\.current === key/,
    );
  });
});
