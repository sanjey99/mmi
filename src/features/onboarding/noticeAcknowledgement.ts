export const PRIVACY_NOTICE_VERSION = '2026-12-12.2';

const UNIVERSITY_TARGETS = new Set([
  'oxford', 'cambridge', 'ucl', 'imperial', "king's", 'edinburgh',
  'manchester', 'bristol', 'leeds', 'other',
]);

type RpcError = Readonly<{ code?: string; message?: string }>;
type RpcResult = Readonly<{ data: unknown; error: RpcError | null }>;
export type CandidateOnboardingRpcClient = Readonly<{
  rpc: (name: string, args?: Record<string, unknown>) => PromiseLike<RpcResult>;
}>;

export type CandidateOnboardingNoticeStatus = Readonly<{
  acknowledgementRequired: boolean;
  noticeVersion: typeof PRIVACY_NOTICE_VERSION;
}>;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function validEntryYear(entryYear: number): boolean {
  return Number.isInteger(entryYear) && entryYear >= 2026 && entryYear <= 2028;
}

function normalizeUniversityTarget(universityTarget: string): string {
  return universityTarget.trim().toLowerCase();
}

function validateCandidateDetails(universityTarget: string, entryYear: number): string {
  const normalizedTarget = normalizeUniversityTarget(universityTarget);
  if (!UNIVERSITY_TARGETS.has(normalizedTarget)) {
    throw new Error('Choose a listed target university.');
  }
  if (!validEntryYear(entryYear)) throw new Error('Choose a listed entry year.');
  return normalizedTarget;
}

function parseStatus(value: unknown): CandidateOnboardingNoticeStatus {
  const status = record(value);
  if (!status
    || Object.keys(status).length !== 2
    || typeof status.acknowledgementRequired !== 'boolean'
    || status.noticeVersion !== PRIVACY_NOTICE_VERSION) {
    throw new Error('The privacy notice acknowledgement could not be verified.');
  }
  return {
    acknowledgementRequired: status.acknowledgementRequired,
    noticeVersion: PRIVACY_NOTICE_VERSION,
  };
}

export async function getCandidateOnboardingNoticeStatus(
  client: CandidateOnboardingRpcClient,
): Promise<CandidateOnboardingNoticeStatus> {
  const { data, error } = await client.rpc('get_candidate_onboarding_notice_status', {
    p_privacy_notice_version: PRIVACY_NOTICE_VERSION,
  });
  if (error) throw error;
  return parseStatus(data);
}

export async function completeCandidateOnboarding(
  client: CandidateOnboardingRpcClient,
  details: Readonly<{ universityTarget: string; entryYear: number }>,
): Promise<Readonly<{ acknowledged: true }>> {
  const universityTarget = validateCandidateDetails(details.universityTarget, details.entryYear);
  const { data, error } = await client.rpc('complete_candidate_onboarding', {
    p_university_target: universityTarget,
    p_entry_year: details.entryYear,
    p_privacy_notice_version: PRIVACY_NOTICE_VERSION,
  });
  if (error) throw error;
  const response = record(data);
  if (!response || Object.keys(response).length !== 1 || response.acknowledged !== true) {
    throw new Error('The privacy notice acknowledgement could not be verified.');
  }
  return { acknowledged: true };
}
