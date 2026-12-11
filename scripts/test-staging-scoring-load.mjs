const stagingUrl = 'https://obfwfoykalvoxqdnosus.supabase.co';
const accountCount = 50;
const scoringAccountCount = 10;
const adminBatchSize = 5;
const model = 'gpt-6-luna';
const privacyNoticeVersion = '2026-12-12.2';
const rates = {
  ai_input_rate_per_million: 0.10,
  ai_cached_input_rate_per_million: 0.01,
  ai_output_rate_per_million: 0.50,
};
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const expectedScoringErrors = new Set([
  'rate_limited', 'not_ready', 'in_progress', 'provider_failed', 'invalid_provider_response', 'unavailable',
]);

const syntheticAnswer = [
  'I would listen to the people involved, check what matters to them, and identify any immediate safety concern before suggesting a solution.',
  'I would explain my responsibilities as a student and ask the supervising clinician for guidance. I would share relevant facts privately and check the local policy.',
  'I would agree on a practical next step, document who will act, and follow up to check whether the issue was resolved.',
];

async function hasServiceAuthorization(request, serviceKey) {
  const encoder = new TextEncoder();
  const [actual, expected] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(request.headers.get('authorization') ?? '')),
    crypto.subtle.digest('SHA-256', encoder.encode(`Bearer ${serviceKey}`)),
  ]);
  let difference = 0;
  const expectedBytes = new Uint8Array(expected);
  for (const [index, byte] of new Uint8Array(actual).entries()) difference |= byte ^ expectedBytes[index];
  return difference === 0;
}

function createApi(fetchImpl, serviceKey, publicKey) {
  return async (path, { method = 'GET', body, token = serviceKey, timeoutMs = 15_000 } = {}) => {
    const headers = { apikey: token === serviceKey ? serviceKey : publicKey, 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetchImpl(`${stagingUrl}${path}`, {
      method, headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) {
      const code = expectedScoringErrors.has(data?.code) ? data.code : `http_${response.status}`;
      throw new Error(code);
    }
    return data;
  };
}

async function matchingModel(api) {
  const keys = ['ai_provider', 'ai_model', ...Object.keys(rates)].join(',');
  const rows = await api(`/rest/v1/app_config?select=key,value&key=in.(${keys})`);
  const config = Object.fromEntries(rows.map(({ key, value }) => [key, value]));
  return config.ai_provider === 'openai' && config.ai_model === model
    && Object.entries(rates).every(([key, expected]) => Number(config[key]) === expected);
}

async function createFixtures(api, runId, fixtures) {
  for (let offset = 0; offset < accountCount; offset += adminBatchSize) {
    const batch = await Promise.allSettled(Array.from({ length: adminBatchSize }, async (_, index) => {
      const email = `load-${runId}-${offset + index + 1}@example.test`;
      const user = await api('/auth/v1/admin/users', { method: 'POST', body: { email, email_confirm: true } });
      if (!uuid.test(user?.id) || user.email !== email) throw new Error('invalid_fixture_identity');
      fixtures.push({ id: user.id, email });
    }));
    if (batch.some(({ status }) => status === 'rejected')) throw new Error('fixture_provisioning_failed');
  }
}

async function prepareStation(api, { id, email }) {
  const link = await api('/auth/v1/admin/generate_link', { method: 'POST', body: { type: 'magiclink', email } });
  if (!link?.hashed_token) throw new Error('fixture_link_failed');
  const auth = await api('/auth/v1/verify', { method: 'POST', body: { type: 'email', token_hash: link.hashed_token }, token: null });
  if (!auth?.access_token || auth.user?.id !== id) throw new Error('fixture_login_failed');
  const rpc = (name, body) => api(`/rest/v1/rpc/${name}`, { method: 'POST', body, token: auth.access_token });
  const onboarding = await rpc('complete_candidate_onboarding', {
    p_university_target: 'other', p_entry_year: 2027, p_privacy_notice_version: privacyNoticeVersion,
  });
  if (onboarding?.acknowledged !== true) throw new Error('fixture_onboarding_failed');
  const start = await rpc('start_candidate_mmi_station_session', { p_scope: 'all' });
  const waitMs = Date.parse(start?.phaseEndsAt) - Date.parse(start?.serverNow);
  if (!uuid.test(start?.sessionId) || start.phase !== 'scenario' || !Number.isFinite(waitMs) || waitMs < 0 || waitMs > 60_000) {
    throw new Error('fixture_station_start_failed');
  }
  return { rpc, sessionId: start.sessionId, token: auth.access_token, waitMs };
}

async function finalizeFixture({ rpc, sessionId }, index) {
  const lookup = { p_session_id: sessionId };
  const answer = Array.from({ length: index < 3 ? 1 : index < 7 ? 3 : 8 }, (_, i) => syntheticAnswer[i % 3]).join(' ');

  // Complete the normal five-response sequence. Only the first answer should
  // produce a score, so the remaining four responses use the skip path.
  for (let order = 1; order <= 5; order++) {
    const response = await rpc('get_candidate_mmi_station_session', lookup);
    if (response?.phase !== 'response' || response.promptOrder !== order) throw new Error('fixture_response_not_open');
    const prompt = { ...lookup, p_prompt_order: order };
    const answered = order === 1;
    await rpc('checkpoint_candidate_mmi_station_response', {
      ...prompt, p_transcript: answered ? answer : '', p_client_revision: 1,
    });
    const finalized = await rpc('finalize_candidate_mmi_station_response', { ...prompt, p_finalization_key: crypto.randomUUID() });
    if (finalized?.responseState !== (answered ? 'response' : 'no_response') ||
      (answered && finalized.scoringStatus !== 'pending')) throw new Error('fixture_finalization_failed');
  }
  const station = await rpc('get_candidate_mmi_station_session', lookup);
  if (station?.phase !== 'completed') throw new Error('fixture_station_not_complete');
}

async function scoreBurst(api, stations) {
  const failures = {};
  const startedAt = performance.now();
  const attempts = await Promise.all(stations.map(async ({ sessionId, token }) => {
    try {
      const result = await api('/functions/v1/score-candidate-mmi-response', {
        method: 'POST', body: { sessionId, promptOrder: 1 }, token, timeoutMs: 30_000,
      });
      if (result?.status === 'scored') return true;
      failures.unexpected_response = (failures.unexpected_response ?? 0) + 1;
    } catch (error) {
      const code = expectedScoringErrors.has(error.message) || /^http_\d{3}$/.test(error.message) ? error.message : 'request_failed';
      failures[code] = (failures[code] ?? 0) + 1;
    }
    return false;
  }));
  return { scored: attempts.filter(Boolean).length, failures, elapsedMs: Math.round(performance.now() - startedAt) };
}

async function summarizeUsage(api, stations) {
  const ids = stations.map(({ sessionId }) => sessionId).join(',');
  const select = 'session_id,model,latency_ms,estimated_cost,outcome';
  const usage = await api(`/rest/v1/mmi_ai_usage_events?select=${select}&session_id=in.(${ids})`);
  const costs = usage.map(({ estimated_cost: cost }) => cost == null ? NaN : Number(cost));
  const allCostsKnown = usage.length === scoringAccountCount && costs.every((cost) => Number.isFinite(cost) && cost >= 0);
  const rounded = (value) => Number(value.toFixed(8));
  return {
    rows: usage.length,
    scoredOnLuna: new Set(usage.filter((row) => row.outcome === 'scored' && row.model === model).map((row) => row.session_id)).size,
    maxProviderLatencyMs: usage.length ? Math.max(...usage.map((row) => row.latency_ms)) : null,
    largestObservedCostUsd: allCostsKnown ? rounded(Math.max(...costs)) : null,
    totalCostUsd: allCostsKnown ? rounded(costs.reduce((total, cost) => total + cost, 0)) : null,
  };
}

async function removeFixtures(api, fixtures) {
  let removed = 0;
  for (let offset = 0; offset < fixtures.length; offset += adminBatchSize) {
    const batch = await Promise.allSettled(fixtures.slice(offset, offset + adminBatchSize).map(({ id }) =>
      api(`/auth/v1/admin/users/${id}`, { method: 'DELETE' })));
    removed += batch.filter(({ status }) => status === 'fulfilled').length;
  }
  return removed;
}

async function settleFixtureTasks(tasks) {
  const results = await Promise.allSettled(tasks);
  if (results.some(({ status }) => status === 'rejected')) throw new Error('fixture_task_failed');
  return results.map(({ value }) => value);
}

export function createStagingScoringLoad({ url, serviceKey, publicKey, fetchImpl = fetch, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  let active = false;
  return async (request) => {
    if (url !== stagingUrl || !serviceKey || !publicKey || serviceKey === publicKey) return Response.json({ code: 'not_found' }, { status: 404 });
    if (request.method !== 'POST') return Response.json({ code: 'method_not_allowed' }, { status: 405 });
    if (!await hasServiceAuthorization(request, serviceKey)) return Response.json({ code: 'unauthorized' }, { status: 401 });
    if (active) return Response.json({ code: 'test_already_running' }, { status: 409 });

    const api = createApi(fetchImpl, serviceKey, publicKey);
    const runId = crypto.randomUUID();
    const fixtures = [];
    let status = 502;
    let report = { runId };
    let stage = 'check_model';
    active = true;
    try {
      if (!await matchingModel(api)) return Response.json({ code: 'unexpected_model_or_rates' }, { status: 409 });
      stage = 'create_fixtures';
      await createFixtures(api, runId, fixtures);
      stage = 'start_stations';
      const stations = await settleFixtureTasks(fixtures.slice(0, scoringAccountCount).map((fixture) => prepareStation(api, fixture)));
      await wait(Math.max(...stations.map((station) => station.waitMs)) + 1_500);
      stage = 'finalize_responses';
      await settleFixtureTasks(stations.map(finalizeFixture));
      stage = 'score_responses';
      const burst = await scoreBurst(api, stations);
      report = { ...report, ...burst };
      stage = 'verify_usage';
      const usage = await summarizeUsage(api, stations);
      report = { ...report, usage };
      if (burst.scored === scoringAccountCount && usage.scoredOnLuna === scoringAccountCount && usage.totalCostUsd !== null) status = 200;
    } catch {
      report = { ...report, error: stage };
    } finally {
      const removed = await removeFixtures(api, fixtures);
      report = { ...report, confirmedAccounts: fixtures.length, removedAccounts: removed };
      if (removed !== fixtures.length) status = 502;
      active = false;
    }
    return Response.json(report, { status });
  };
}

if (globalThis.Deno?.serve) {
  Deno.serve(createStagingScoringLoad({
    url: Deno.env.get('SUPABASE_URL'),
    serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
    publicKey: Deno.env.get('SUPABASE_ANON_KEY'),
  }));
}
