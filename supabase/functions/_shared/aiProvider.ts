// @ts-ignore Deno Edge module resolution requires the explicit TypeScript extension.
import { assertSafeProviderUrl, type ResolveDns } from './providerUrl.ts';

export const AI_PROVIDER_TIMEOUT_MS = 60_000;
export const MMI_SCORING_CLAIM_LEASE_MS = 180_000;
export const MAX_AI_FEEDBACK_LENGTH = 2_000;
export const MAX_IMPROVEMENT_TIP_LENGTH = 1_000;
// Responses generation billed one more input token than the matching preflight in the hosted check.
const SCORING_COUNT_HEADROOM = 4;
const SCORING_COUNT_TIMEOUT_MS = 12_000;
const BUILT_IN_PROVIDER_HOSTS = Object.freeze(['api.anthropic.com', 'api.openai.com']);
const MAX_DIAGNOSTIC_REQUEST_ID_LENGTH = 128;
const DIAGNOSTIC_REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export interface AiConfig {
  provider: string;
  apiKey: string;
  model: string;
  baseUrl: string | null;
  inputRatePerMillion: number;
  cachedInputRatePerMillion: number;
  outputRatePerMillion: number;
}

export type AiTokenUsage = Readonly<{
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}>;

export type AiProviderResult = Readonly<{
  content: string;
  usage: AiTokenUsage | null;
  rubricEvidenceIds?: readonly string[];
}>;

type AiProviderConnectionConfig = Readonly<Pick<AiConfig, 'provider' | 'apiKey' | 'model' | 'baseUrl'>>;

export interface AiProviderRequest {
  systemPrompt: string;
  userContent: string;
  maxTokens: number;
  responseSchema?: Readonly<Record<string, unknown>>;
  rubricEvidenceIds?: readonly string[];
  rubricFallbacks?: readonly RubricScoringInput[];
}

type RubricScoringInput = Readonly<{
  userContent: string;
  responseSchema?: AiProviderRequest['responseSchema'];
  rubricEvidenceIds: readonly string[];
}>;

export type RubricScoringBudget = Readonly<{
  maxInputTokens: number;
  maxOutputTokens: number;
  inputRate: number;
  cachedInputRate: number;
  outputRate: number;
  estimatedInputRate: number;
}>;

const GPT4O_MINI_RUBRIC_BUDGET: RubricScoringBudget = Object.freeze({
  maxInputTokens: 1_150, maxOutputTokens: 400,
  inputRate: 0.15, cachedInputRate: 0.075, outputRate: 0.60, estimatedInputRate: 0.15,
});
const LUNA_RUBRIC_BUDGET: RubricScoringBudget = Object.freeze({
  maxInputTokens: 1_320, maxOutputTokens: 500,
  // The usage ledger has no cache-write column. Estimate all uncached input at the 30-minute write rate.
  inputRate: 0.10, cachedInputRate: 0.01, outputRate: 0.50, estimatedInputRate: 0.125,
});

export function rubricScoringBudget(config: Pick<AiConfig, 'provider' | 'model'>): RubricScoringBudget | undefined {
  if (config.provider !== 'openai') return undefined;
  if (config.model === 'gpt-4o-mini' || config.model === 'gpt-4o-mini-2024-07-18') return GPT4O_MINI_RUBRIC_BUDGET;
  if (config.model === 'gpt-6-luna') return LUNA_RUBRIC_BUDGET;
  return undefined;
}

export interface LegacyScoreResponse {
  structure: number;
  ethics: number;
  communication: number;
  reflection: number;
  nhs_awareness: number;
  overall_pct: number;
  ai_feedback: string;
  improvement_tip: string;
}

export type ProviderRequestStage = 'configuration' | 'dns_preflight' | 'network' | 'http' | 'response_shape' | 'input_budget';
type DiagnosticProvider = 'anthropic' | 'openai' | 'openai_compatible' | 'unknown';

interface ProviderRequestErrorOptions {
  status?: number;
  providerRequestId?: string | null;
  usage?: AiTokenUsage | null;
}

export class ProviderRequestError extends Error {
  readonly stage: ProviderRequestStage;
  readonly status?: number;
  readonly providerRequestId?: string;
  readonly usage: AiTokenUsage | null;

  constructor(stage: ProviderRequestStage, options: ProviderRequestErrorOptions = {}) {
    super('AI_PROVIDER_REQUEST_FAILED');
    this.name = 'ProviderRequestError';
    this.stage = stage;
    if (typeof options.status === 'number' && Number.isInteger(options.status) && options.status >= 100 && options.status <= 599) {
      this.status = options.status;
    }
    this.providerRequestId = sanitizeDiagnosticRequestId(options.providerRequestId);
    this.usage = options.usage ?? null;
  }
}

/** Accept only bounded, token-safe identifiers before emitting operational diagnostics. */
export function sanitizeDiagnosticRequestId(value: string | null | undefined): string | undefined {
  if (
    typeof value !== 'string'
    || !value
    || value.length > MAX_DIAGNOSTIC_REQUEST_ID_LENGTH
    || !DIAGNOSTIC_REQUEST_ID_PATTERN.test(value)
  ) return undefined;
  return value;
}

function diagnosticProvider(provider: string): DiagnosticProvider {
  if (provider === 'anthropic') return 'anthropic';
  if (provider === 'openai') return 'openai';
  if (provider === 'openai_compatible') return 'openai_compatible';
  return 'unknown';
}

/** Produces the sole allowlisted shape permitted in provider-failure logs. */
export function providerFailureDiagnostic(
  functionRequestId: string | null | undefined,
  provider: string,
  error: ProviderRequestError,
): {
  functionRequestId?: string;
  provider: DiagnosticProvider;
  stage: ProviderRequestStage;
  status?: number;
  providerRequestId?: string;
} {
  const diagnostic: {
    functionRequestId?: string;
    provider: DiagnosticProvider;
    stage: ProviderRequestStage;
    status?: number;
    providerRequestId?: string;
  } = {
    provider: diagnosticProvider(provider),
    stage: error.stage,
  };
  const safeFunctionRequestId = sanitizeDiagnosticRequestId(functionRequestId);
  if (safeFunctionRequestId) diagnostic.functionRequestId = safeFunctionRequestId;
  if (error.status !== undefined) diagnostic.status = error.status;
  if (error.providerRequestId) diagnostic.providerRequestId = error.providerRequestId;
  return diagnostic;
}

function readEdgeSecret(name: string): string | undefined {
  const deno = globalThis as typeof globalThis & {
    Deno?: { env?: { get?: (key: string) => string | undefined } };
  };
  return deno.Deno?.env?.get?.(name);
}

function providerAllowedHosts(): string[] {
  const configured = readEdgeSecret('AI_PROVIDER_ALLOWED_HOSTS')
    ?.split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean) ?? [];
  return [...BUILT_IN_PROVIDER_HOSTS, ...configured];
}

const resolveDenoDns: ResolveDns = async (hostname, recordType) => {
  const deno = globalThis as typeof globalThis & {
    Deno?: { resolveDns?: ResolveDns };
  };
  if (!deno.Deno?.resolveDns) throw new ProviderRequestError('dns_preflight');
  return deno.Deno.resolveDns(hostname, recordType);
};

// Validate the effective model and endpoint before reserving a paid response.
export async function isPaidScoringConfigReady(config: AiConfig): Promise<boolean> {
  if (!config.apiKey.trim() || !config.model.trim() || config.model.trim() === 'claude-3-5-haiku-20241022'
    || !(config.inputRatePerMillion > 0 && config.outputRatePerMillion > 0 && config.cachedInputRatePerMillion >= 0)) return false;
  if (config.provider !== 'openai_compatible') return config.provider === 'anthropic' || config.provider === 'openai';
  try {
    await assertSafeProviderUrl(config.baseUrl ?? '', providerAllowedHosts(), resolveDenoDns);
    return true;
  } catch {
    return false;
  }
}

function openAiEndpoint(baseUrl: URL): string {
  const endpoint = new URL(baseUrl.toString());
  endpoint.pathname = `${endpoint.pathname.replace(/\/?v1\/?$/, '').replace(/\/$/, '')}/v1/chat/completions`;
  return endpoint.toString();
}

function providerResponseContent(provider: string, payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const response = payload as {
    content?: Array<{ text?: unknown }>;
    stop_reason?: unknown;
    choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown; refusal?: unknown } }>;
  };
  if (provider === 'anthropic') {
    if (response.stop_reason !== undefined && response.stop_reason !== 'end_turn' && response.stop_reason !== 'stop_sequence') {
      return undefined;
    }
  } else {
    const choice = response.choices?.[0];
    // A token limit can return valid-looking partial JSON; never grade it.
    if (choice?.finish_reason !== undefined && choice.finish_reason !== 'stop') return undefined;
    if (choice?.message?.refusal !== undefined && choice.message.refusal !== null) return undefined;
  }
  const content = provider === 'anthropic'
    ? response.content?.[0]?.text
    : response.choices?.[0]?.message?.content;
  return typeof content === 'string' && content.trim() ? content : undefined;
}

function validTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function providerTokenUsage(provider: string, payload: unknown): AiTokenUsage | null {
  if (!payload || typeof payload !== 'object') return null;
  const usage = (payload as { usage?: unknown }).usage;
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null;
  const record = usage as Record<string, unknown>;
  if (provider === 'anthropic') {
    const inputTokens = record.input_tokens;
    const cachedInputTokens = record.cache_read_input_tokens ?? 0;
    const outputTokens = record.output_tokens;
    if (!validTokenCount(inputTokens) || !validTokenCount(cachedInputTokens) || !validTokenCount(outputTokens)) return null;
    return Object.freeze({ inputTokens, cachedInputTokens, outputTokens });
  }
  const promptTokens = record.prompt_tokens;
  const details = record.prompt_tokens_details;
  if (details !== undefined && details !== null && (typeof details !== 'object' || Array.isArray(details))) return null;
  const cachedInputTokens = details === undefined || details === null
    ? 0
    : (details as Record<string, unknown>).cached_tokens ?? 0;
  const outputTokens = record.completion_tokens;
  if (!validTokenCount(promptTokens) || !validTokenCount(cachedInputTokens) || !validTokenCount(outputTokens) || cachedInputTokens > promptTokens) return null;
  return Object.freeze({ inputTokens: Math.max(promptTokens - cachedInputTokens, 0), cachedInputTokens, outputTokens });
}

/** Converts the app's equivalent `oneOf` unions to OpenAI's supported `anyOf` subset. */
function openAiStructuredOutputSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(openAiStructuredOutputSchema);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [
    key === 'oneOf' ? 'anyOf' : key,
    openAiStructuredOutputSchema(child),
  ]));
}

async function postResponsesJson(endpoint: string, apiKey: string, body: object, timeoutMs: number) {
  let response: Response;
  try {
    response = await fetch(`https://api.openai.com/v1/responses${endpoint}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new ProviderRequestError('network');
  }
  const providerRequestId = response.headers.get('x-request-id');
  if (!response.ok) throw new ProviderRequestError('http', { status: response.status, providerRequestId });
  try {
    return { payload: await response.json(), providerRequestId };
  } catch {
    throw new ProviderRequestError('response_shape', { providerRequestId });
  }
}

function parseBudgetedGeneration(payload: {
  status?: unknown; service_tier?: unknown;
  output?: { type?: string; content?: { type?: string; text?: unknown }[] }[];
  usage?: { input_tokens?: unknown; input_tokens_details?: { cached_tokens?: unknown }; output_tokens?: unknown };
} | null, providerRequestId: string | null, rubricEvidenceIds: readonly string[], budget: RubricScoringBudget): AiProviderResult {
  const input = payload?.usage?.input_tokens;
  const cached = payload?.usage?.input_tokens_details?.cached_tokens ?? 0;
  const output = payload?.usage?.output_tokens;
  const usage = validTokenCount(input) && validTokenCount(cached) && validTokenCount(output) && cached <= input
    ? Object.freeze({ inputTokens: input - cached, cachedInputTokens: cached, outputTokens: output }) : null;
  const messages = Array.isArray(payload?.output) ? payload.output.filter((item) => item?.type === 'message') : [];
  const parts = messages.length === 1 ? messages[0].content : undefined;
  const content = Array.isArray(parts) && parts.length === 1 && parts[0]?.type === 'output_text' ? parts[0].text : undefined;
  if (payload?.status !== 'completed' || payload.service_tier !== 'default' || usage === null
    || usage.inputTokens + usage.cachedInputTokens > budget.maxInputTokens
    || usage.outputTokens > budget.maxOutputTokens
    || typeof content !== 'string' || !content.trim()) {
    throw new ProviderRequestError('response_shape', { providerRequestId, usage });
  }
  return Object.freeze({ content, usage, rubricEvidenceIds });
}

async function callBudgetedOpenAiProvider(
  config: AiProviderConnectionConfig,
  request: AiProviderRequest,
  evidenceIds: readonly string[],
  budget: RubricScoringBudget,
): Promise<AiProviderResult> {
  const inputs: readonly RubricScoringInput[] = [
    { userContent: request.userContent, responseSchema: request.responseSchema, rubricEvidenceIds: evidenceIds },
    ...(request.rubricFallbacks ?? []).slice(0, 2),
  ];
  for (const input of inputs) {
    if (!input.responseSchema || input.rubricEvidenceIds.length === 0) throw new ProviderRequestError('configuration');
    const countedBody = {
      model: config.model, instructions: request.systemPrompt, input: input.userContent,
      ...(config.model === 'gpt-6-luna' ? { reasoning: { effort: 'none' } } : {}),
      text: { format: { type: 'json_schema', name: 'mmi_assessment', strict: true, schema: openAiStructuredOutputSchema(input.responseSchema) } },
    };
    const count = await postResponsesJson('/input_tokens', config.apiKey, countedBody, SCORING_COUNT_TIMEOUT_MS);
    const inputTokens: unknown = count.payload?.input_tokens;
    if (!validTokenCount(inputTokens) || inputTokens === 0) {
      throw new ProviderRequestError('response_shape', { providerRequestId: count.providerRequestId });
    }
    if (inputTokens > budget.maxInputTokens - SCORING_COUNT_HEADROOM) continue;
    const generation = await postResponsesJson('', config.apiKey, {
      ...countedBody, max_output_tokens: budget.maxOutputTokens, service_tier: 'default', store: false,
      ...(config.model === 'gpt-6-luna' ? { prompt_cache_options: { ttl: '30m' } } : { temperature: 0.3 }),
    }, AI_PROVIDER_TIMEOUT_MS);
    return parseBudgetedGeneration(generation.payload, generation.providerRequestId, input.rubricEvidenceIds, budget);
  }
  throw new ProviderRequestError('input_budget');
}

/** Keeps untrusted content in a data-only, independently delimited prompt section. */
export function formatScoringUserContent(questionText: string, answerText: string): string {
  return `QUESTION_JSON:\n${JSON.stringify(questionText)}\n\nSTUDENT_ANSWER_JSON:\n${JSON.stringify(answerText)}`;
}

/** Parses the unchanged legacy score shape without coercing provider-controlled values. */
export function parseLegacyScoreResponse(raw: unknown): LegacyScoreResponse {
  if (typeof raw !== 'string') throw new Error('AI_PROVIDER_RESPONSE_INVALID');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('AI_PROVIDER_RESPONSE_INVALID');
  }
  const keys = ['structure', 'ethics', 'communication', 'reflection', 'nhs_awareness', 'overall_pct', 'ai_feedback', 'improvement_tip'];
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('AI_PROVIDER_RESPONSE_INVALID');
  const record = parsed as Record<string, unknown>;
  if (Object.keys(record).length !== keys.length || keys.some((key) => !(key in record))) {
    throw new Error('AI_PROVIDER_RESPONSE_INVALID');
  }
  const dimensions = ['structure', 'ethics', 'communication', 'reflection', 'nhs_awareness'] as const;
  if (dimensions.some((key) => !Number.isInteger(record[key]) || (record[key] as number) < 1 || (record[key] as number) > 5)) {
    throw new Error('AI_PROVIDER_RESPONSE_INVALID');
  }
  if (!Number.isInteger(record.overall_pct) || (record.overall_pct as number) < 0 || (record.overall_pct as number) > 100) {
    throw new Error('AI_PROVIDER_RESPONSE_INVALID');
  }
  const computedOverall = Math.round(dimensions.reduce((sum, key) => sum + Number(record[key]), 0) / dimensions.length * 20);
  if (record.overall_pct !== computedOverall) throw new Error('AI_PROVIDER_RESPONSE_INVALID');
  if (
    typeof record.ai_feedback !== 'string'
    || !record.ai_feedback
    || record.ai_feedback !== record.ai_feedback.trim()
    || record.ai_feedback.length > MAX_AI_FEEDBACK_LENGTH
    || typeof record.improvement_tip !== 'string'
    || !record.improvement_tip
    || record.improvement_tip !== record.improvement_tip.trim()
    || record.improvement_tip.length > MAX_IMPROVEMENT_TIP_LENGTH
  ) {
    throw new Error('AI_PROVIDER_RESPONSE_INVALID');
  }
  return {
    structure: record.structure as number,
    ethics: record.ethics as number,
    communication: record.communication as number,
    reflection: record.reflection as number,
    nhs_awareness: record.nhs_awareness as number,
    overall_pct: computedOverall,
    ai_feedback: record.ai_feedback,
    improvement_tip: record.improvement_tip,
  };
}

export async function callConfiguredProvider(
  config: AiProviderConnectionConfig,
  request: AiProviderRequest,
): Promise<AiProviderResult> {
  if (request.rubricEvidenceIds !== undefined) {
    const budget = rubricScoringBudget(config);
    if (!budget) throw new ProviderRequestError('configuration');
    return callBudgetedOpenAiProvider(config, request, request.rubricEvidenceIds, budget);
  }
  let provider: 'anthropic' | 'openai';
  let customOpenAiCompatible = false;
  switch (config.provider) {
    case 'anthropic':
      provider = 'anthropic';
      break;
    case 'openai':
      provider = 'openai';
      break;
    case 'openai_compatible':
      provider = 'openai';
      customOpenAiCompatible = true;
      break;
    default:
      throw new ProviderRequestError('configuration');
  }
  let url = provider === 'anthropic'
    ? 'https://api.anthropic.com/v1/messages'
    : 'https://api.openai.com/v1/chat/completions';

  if (customOpenAiCompatible) {
    let baseUrl: URL;
    try {
      baseUrl = await assertSafeProviderUrl(config.baseUrl ?? '', providerAllowedHosts(), resolveDenoDns);
      // `fetch` resolves hostnames independently, so revalidate immediately before it.
      await assertSafeProviderUrl(config.baseUrl ?? '', providerAllowedHosts(), resolveDenoDns);
    } catch {
      throw new ProviderRequestError('dns_preflight');
    }
    url = openAiEndpoint(baseUrl);
  }
  const headers: Record<string, string> = provider === 'anthropic'
    ? {
      'Content-Type': 'application/json',
      'x-api-key': config.apiKey,
      'anthropic-version': '2023-06-01',
    }
    : {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    };
  const usesGpt55ChatParameters = /^gpt-5\.5(?:-|$)/.test(config.model);
  const usesGpt6LunaChatParameters = !customOpenAiCompatible && /^gpt-6-luna(?:-|$)/.test(config.model);
  const usesReasoningChatParameters = usesGpt55ChatParameters
    || usesGpt6LunaChatParameters
    || /^o[134](?:-|$)/.test(config.model);
  const supportsReasoningEffort = !/^o1-(?:mini|preview)(?:-|$)/.test(config.model);
  const body = provider === 'anthropic'
    ? {
      model: config.model,
      max_tokens: request.maxTokens,
      system: request.systemPrompt,
      messages: [{ role: 'user', content: request.userContent }],
    }
    : {
      model: config.model,
      ...(usesReasoningChatParameters
        ? {
          max_completion_tokens: request.maxTokens,
          // Custom endpoints may not implement OpenAI's reasoning controls.
          ...(!customOpenAiCompatible && supportsReasoningEffort ? { reasoning_effort: 'low' } : {}),
        }
        : { max_tokens: request.maxTokens, temperature: 0.3 }),
      messages: [
        { role: 'system', content: request.systemPrompt },
        { role: 'user', content: request.userContent },
      ],
      ...(request.responseSchema === undefined ? {} : {
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'mmi_assessment',
            strict: true,
            schema: openAiStructuredOutputSchema(request.responseSchema),
          },
        },
      }),
    };

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(AI_PROVIDER_TIMEOUT_MS),
    });
  } catch {
    throw new ProviderRequestError('network');
  }
  const providerRequestId = response.headers.get('x-request-id');
  if (!response.ok) {
    throw new ProviderRequestError('http', { status: response.status, providerRequestId });
  }

  let usage: AiTokenUsage | null = null;
  try {
    const payload = await response.json();
    usage = providerTokenUsage(provider, payload);
    const content = providerResponseContent(provider, payload);
    if (content === undefined) throw new TypeError('Provider response is missing content');
    return Object.freeze({ content, usage });
  } catch {
    throw new ProviderRequestError('response_shape', { providerRequestId, usage });
  }
}
