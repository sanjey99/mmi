import type { AdminMmiRpcClient, AdminMmiRpcResult, AdminMmiStationDraft } from '../adminMmi/types';

export type WorkbookImportChange = Readonly<{
  station: AdminMmiStationDraft;
  action: 'upsert' | 'archive';
  removeQuestionIds: readonly string[];
  sourceRow: number;
}>;

export type WorkbookImportPreviewEntry = Readonly<{
  stationId: string;
  change: 'new' | 'update' | 'unchanged' | 'archive' | 'conflict';
  version: number | null;
  details: readonly string[];
}>;

export type WorkbookImportBatch = Readonly<{
  id: string;
  label: string;
  status: 'draft' | 'published';
  createdAt: string;
  entries: readonly WorkbookImportPreviewEntry[];
}>;

export type WorkbookImportApiErrorKind = 'access_denied' | 'invalid_request' | 'invalid_response' | 'conflict' | 'unavailable';

const messages: Record<WorkbookImportApiErrorKind, string> = Object.freeze({
  access_denied: 'You do not have access to workbook imports.',
  invalid_request: 'The workbook import request is invalid.',
  invalid_response: 'The workbook import response is invalid.',
  conflict: 'Content changed after the preview. Preview the workbook again before publishing.',
  unavailable: 'Workbook imports are temporarily unavailable.',
});

export class WorkbookImportApiError extends Error {
  readonly kind: WorkbookImportApiErrorKind;
  constructor(kind: WorkbookImportApiErrorKind) {
    super(messages[kind]);
    this.name = 'WorkbookImportApiError';
    this.kind = kind;
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const changes = new Set<WorkbookImportPreviewEntry['change']>(['new', 'update', 'unchanged', 'archive', 'conflict']);
const statuses = new Set<WorkbookImportBatch['status']>(['draft', 'published']);

function invalidResponse(): never { throw new WorkbookImportApiError('invalid_response'); }
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalidResponse();
  return value as Record<string, unknown>;
}
function exact(value: Record<string, unknown>, keys: readonly string[]) {
  const actual = Object.keys(value).sort();
  const wanted = [...keys].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) invalidResponse();
}
function text(value: unknown, maximum: number, allowEmpty = false): string {
  if (typeof value !== 'string' || Array.from(value).length > maximum || (!allowEmpty && !value.trim())) invalidResponse();
  return value;
}
function sourceId(value: unknown): string {
  const id = text(value, 100);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(id)) invalidResponse();
  return id;
}
function version(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) invalidResponse();
  return value;
}
function timestamp(value: unknown): string {
  const parsed = text(value, 50);
  if (!TIMESTAMP_PATTERN.test(parsed) || !Number.isFinite(new Date(parsed).getTime())) invalidResponse();
  return parsed;
}
function stringArray(value: unknown, maximum: number): readonly string[] {
  if (!Array.isArray(value) || value.length > maximum) invalidResponse();
  return Object.freeze(value.map((item) => text(item, 1_000, true)));
}
function parseEntry(value: unknown): WorkbookImportPreviewEntry {
  const row = record(value); exact(row, ['change', 'details', 'stationId', 'version']);
  if (typeof row.change !== 'string' || !changes.has(row.change as WorkbookImportPreviewEntry['change'])) invalidResponse();
  return Object.freeze({
    stationId: sourceId(row.stationId),
    change: row.change as WorkbookImportPreviewEntry['change'],
    version: version(row.version),
    details: stringArray(row.details, 50),
  });
}
function parseEntries(value: unknown): readonly WorkbookImportPreviewEntry[] {
  if (!Array.isArray(value) || value.length > 1_000) invalidResponse();
  return Object.freeze(value.map(parseEntry));
}
function parseBatch(value: unknown): WorkbookImportBatch {
  const row = record(value); exact(row, ['createdAt', 'entries', 'id', 'label', 'status']);
  if (typeof row.status !== 'string' || !statuses.has(row.status as WorkbookImportBatch['status'])) invalidResponse();
  const id = text(row.id, 50);
  if (!UUID_PATTERN.test(id)) invalidResponse();
  return Object.freeze({
    id,
    label: text(row.label, 200),
    status: row.status as WorkbookImportBatch['status'],
    createdAt: timestamp(row.createdAt),
    entries: parseEntries(row.entries),
  });
}
function mapError(error: NonNullable<AdminMmiRpcResult['error']>): WorkbookImportApiError {
  if (error.code === '42501') return new WorkbookImportApiError('access_denied');
  if (error.code === '40001' || error.message === 'mmi_workbook_preview_conflict') return new WorkbookImportApiError('conflict');
  if (error.code === '22023') return new WorkbookImportApiError('invalid_request');
  return new WorkbookImportApiError('unavailable');
}
function validateChanges(value: readonly WorkbookImportChange[]): readonly WorkbookImportChange[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 1_000) throw new WorkbookImportApiError('invalid_request');
  for (const change of value) {
    if (!change || (change.action !== 'upsert' && change.action !== 'archive') || !Number.isSafeInteger(change.sourceRow) || change.sourceRow < 2
      || !Array.isArray(change.removeQuestionIds) || change.removeQuestionIds.some((id: string) => !/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(id))) throw new WorkbookImportApiError('invalid_request');
  }
  return value;
}

export function createWorkbookImportApi(client: AdminMmiRpcClient) {
  async function request<T>(name: string, args: Record<string, unknown> | undefined, parser: (value: unknown) => T): Promise<T> {
    let response: AdminMmiRpcResult;
    try { response = await (args === undefined ? client.rpc(name) : client.rpc(name, args)); }
    catch { throw new WorkbookImportApiError('unavailable'); }
    if (response.error) throw mapError(response.error);
    return parser(response.data);
  }
  return Object.freeze({
    hasAccess: () => request('get_mmi_workbook_access', undefined, (value) => {
      if (typeof value !== 'boolean') invalidResponse();
      return value;
    }),
    preview: (items: readonly WorkbookImportChange[]) => request('preview_mmi_workbook', { p_changes: validateChanges(items) }, parseEntries),
    saveDraft: (items: readonly WorkbookImportChange[], preview: readonly WorkbookImportPreviewEntry[], label: string, requestId: string) => {
      if (!UUID_PATTERN.test(requestId) || typeof label !== 'string' || !label.trim() || Array.from(label).length > 200) return Promise.reject(new WorkbookImportApiError('invalid_request'));
      return request('save_mmi_workbook_draft', { p_changes: validateChanges(items), p_preview: preview, p_label: label.trim(), p_request_id: requestId }, parseBatch);
    },
    listBatches: () => request('list_mmi_workbook_batches', undefined, (value) => {
      if (!Array.isArray(value) || value.length > 100) invalidResponse();
      return Object.freeze(value.map(parseBatch));
    }),
    previewBatch: (batchId: string) => UUID_PATTERN.test(batchId)
      ? request('preview_mmi_workbook_batch', { p_batch_id: batchId }, parseEntries)
      : Promise.reject(new WorkbookImportApiError('invalid_request')),
    publish: (batchId: string) => UUID_PATTERN.test(batchId)
      ? request('publish_mmi_workbook_batch', { p_batch_id: batchId }, parseBatch)
      : Promise.reject(new WorkbookImportApiError('invalid_request')),
  });
}
