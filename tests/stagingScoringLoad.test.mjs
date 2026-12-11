import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStagingScoringLoad } from '../scripts/test-staging-scoring-load.mjs';

const staging = 'https://obfwfoykalvoxqdnosus.supabase.co';
const serviceKey = 'fixture-service-key';
const publicKey = 'fixture-public-key';
const makeRequest = (authorization = `Bearer ${serviceKey}`) => new Request('https://test.invalid/run', {
  method: 'POST', headers: { authorization },
});
const modelConfig = {
  ai_provider: 'openai', ai_model: 'gpt-6-luna', ai_input_rate_per_million: '0.10',
  ai_cached_input_rate_per_million: '0.01', ai_output_rate_per_million: '0.50',
};

function makeFixture({ failScore = false, failProvisioning = false, model = modelConfig.ai_model } = {}) {
  const users = new Map();
  const removed = new Set();
  const onboarded = new Set();
  const checkpoints = new Map();
  const finalized = new Map();
  const scoringUsers = new Set();
  const headers = [];
  let releaseScores;
  const allScoring = new Promise((resolve) => { releaseScores = resolve; });
  const fetchImpl = async (url, init) => {
    const target = new URL(url);
    assert.equal(target.origin, staging);
    const path = target.pathname;
    const token = init.headers.Authorization?.slice('Bearer '.length);
    const body = init.body && JSON.parse(init.body);
    headers.push({ path, token, apiKey: init.headers.apikey });
    if (path === '/rest/v1/app_config') {
      assert.equal(target.searchParams.get('select'), 'key,value');
      assert.doesNotMatch(target.searchParams.get('key'), /ai_api_key/);
      return Response.json(Object.entries({ ...modelConfig, ai_model: model }).map(([key, value]) => ({ key, value })));
    }
    if (path === '/auth/v1/admin/users') {
      const id = crypto.randomUUID();
      assert.match(body.email, /^load-[\da-f-]+-\d+@example\.test$/);
      assert.equal(body.email_confirm, true);
      if (failProvisioning && body.email.endsWith('-2@example.test')) return Response.json({}, { status: 503 });
      users.set(body.email, id);
      return Response.json({ id, email: body.email });
    }
    if (path.startsWith('/auth/v1/admin/users/') && init.method === 'DELETE') {
      const id = path.split('/').at(-1);
      assert.ok([...users.values()].includes(id));
      removed.add(id);
      return new Response(null, { status: 204 });
    }
    if (path === '/auth/v1/admin/generate_link') return Response.json({ hashed_token: users.get(body.email) });
    if (path === '/auth/v1/verify') {
      assert.equal(token, undefined);
      assert.equal(init.headers.apikey, publicKey);
      return Response.json({ access_token: body.token_hash, user: { id: body.token_hash } });
    }
    if (path.endsWith('/complete_candidate_onboarding')) {
      assert.deepEqual(body, {
        p_university_target: 'other', p_entry_year: 2027, p_privacy_notice_version: '2026-12-12.1',
      });
      onboarded.add(token);
      return Response.json({ acknowledged: true });
    }
    if (path.endsWith('/start_candidate_mmi_station_session')) {
      assert.ok(onboarded.has(token));
      return Response.json({ sessionId: token, phase: 'scenario', phaseEndsAt: '2026-12-05T12:00:59Z', serverNow: '2026-12-05T12:00:00Z' });
    }
    if (path.endsWith('/get_candidate_mmi_station_session')) {
      const promptOrder = (finalized.get(token) ?? 0) + 1;
      return Response.json({ sessionId: token, phase: promptOrder > 5 ? 'completed' : 'response', promptOrder });
    }
    if (path.endsWith('/checkpoint_candidate_mmi_station_response')) {
      assert.equal(body.p_session_id, token);
      assert.equal(body.p_prompt_order, (finalized.get(token) ?? 0) + 1);
      assert.equal(body.p_transcript.length > 0, body.p_prompt_order === 1);
      checkpoints.set(token, body.p_prompt_order);
      return Response.json({});
    }
    if (path.endsWith('/finalize_candidate_mmi_station_response')) {
      assert.equal(checkpoints.get(token), body.p_prompt_order);
      finalized.set(token, body.p_prompt_order);
      return Response.json(body.p_prompt_order === 1
        ? { responseState: 'response', scoringStatus: 'pending' }
        : { responseState: 'no_response' });
    }
    if (path === '/functions/v1/score-candidate-mmi-response') {
      assert.equal(finalized.get(token), 5);
      assert.deepEqual(body, { sessionId: token, promptOrder: 1 });
      scoringUsers.add(token);
      if (scoringUsers.size === 10) releaseScores();
      await allScoring;
      return failScore && token === [...scoringUsers][0]
        ? Response.json({ code: 'rate_limited' }, { status: 429 })
        : Response.json({ status: 'scored' });
    }
    if (path === '/rest/v1/mmi_ai_usage_events') {
      const results = [...scoringUsers].slice(failScore ? 1 : 0);
      return Response.json(results.map((session_id) => ({ session_id, model, latency_ms: 2200, estimated_cost: 0.00035, outcome: 'scored' })));
    }
    assert.fail(`Unexpected endpoint ${path}`);
  };
  const run = createStagingScoringLoad({ url: staging, serviceKey, publicKey, fetchImpl, wait: async () => {} });
  return { run, users, removed, onboarded, scoringUsers, headers };
}

test('rejects the production project and non-service callers without network requests', async () => {
  const fetchImpl = () => assert.fail('Unexpected network request');
  const gate = { serviceKey, publicKey, fetchImpl };
  const wrong = createStagingScoringLoad({ ...gate, url: 'https://tliwifhnsytxpcynuwsy.supabase.co' });
  assert.equal((await wrong(makeRequest())).status, 404);
  const right = createStagingScoringLoad({ ...gate, url: staging });
  assert.equal((await right(makeRequest('Bearer wrong-key'))).status, 401);
});

test('creates 50 confirmed Auth fixtures, scores ten simultaneously and cleans up all fixtures', { timeout: 6000 }, async () => {
  const fixture = makeFixture();
  const result = await fixture.run(makeRequest());
  const summary = await result.json();
  assert.equal(result.status, 200);
  assert.equal(fixture.users.size, 50);
  assert.equal(fixture.scoringUsers.size, 10);
  assert.equal(fixture.onboarded.size, 10);
  assert.equal(fixture.removed.size, 50);
  assert.equal(summary.scored, 10);
  assert.equal(summary.usage.totalCostUsd, 0.0035);
  for (const call of fixture.headers.filter(({ path }) => path.startsWith('/rest/v1/rpc/') || path.startsWith('/functions/'))) {
    assert.equal(call.apiKey, publicKey);
    assert.ok(fixture.scoringUsers.has(call.token));
  }
});

test('reports throttled scores and still cleans up every created fixture', async () => {
  const fixture = makeFixture({ failScore: true });
  const result = await fixture.run(makeRequest());
  const summary = await result.json();
  assert.equal(result.status, 502);
  assert.equal(summary.scored, 9);
  assert.deepEqual(summary.failures, { rate_limited: 1 });
  assert.equal(fixture.removed.size, 50);
});

test('requires Luna with the expected rates before creating fixtures', async () => {
  const fixture = makeFixture({ model: 'gpt-5.5' });
  const result = await fixture.run(makeRequest());
  assert.equal(result.status, 409);
  assert.equal(fixture.users.size, 0);
});

test('cleans up successful creations after a partial Auth batch failure', async () => {
  const fixture = makeFixture({ failProvisioning: true });
  const response = await fixture.run(makeRequest());
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error, 'create_fixtures');
  assert.equal(fixture.scoringUsers.size, 0);
  assert.equal(fixture.users.size, 4);
  assert.equal(fixture.removed.size, 4);
});
