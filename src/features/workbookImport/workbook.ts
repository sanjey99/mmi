import type {
  AdminMmiContentStatus,
  AdminMmiCriterionDraft,
  AdminMmiDifficulty,
  AdminMmiQuestionDraft,
  AdminMmiStationDraft,
} from '../adminMmi/types';

const MAX_WORKBOOK_BYTES = 20_000_000;
const MAX_UNCOMPRESSED_BYTES = 80_000_000;
const REQUIRED_SHEETS = ['stations', 'sub_questions', 'marking_criteria'] as const;
const WORKSHEET_NAMES = new Set([...REQUIRED_SHEETS, 'panel_questions']);

type WorkbookSheet = 'stations' | 'sub_questions' | 'marking_criteria' | 'panel_questions';
type StationAction = 'upsert' | 'archive';
type QuestionAction = 'upsert' | 'remove' | 'replace';

export type WorkbookImportIssue = Readonly<{
  sheet: WorkbookSheet | 'workbook';
  row: number;
  severity: 'error' | 'warning';
  message: string;
}>;

export type WorkbookSourceRow = Readonly<{ sheet: WorkbookSheet; row: number }>;

export type WorkbookStationDraft = Readonly<{
  station: AdminMmiStationDraft;
  action: StationAction;
  removeQuestionIds: readonly string[];
  sourceRow: number;
  sourceRows: readonly WorkbookSourceRow[];
}>;

export type WorkbookPanelDraft = Readonly<{
  questionId: string;
  questionText: string;
  stationType: string;
  topic: string;
  difficulty: AdminMmiDifficulty;
  universityTags: readonly string[];
  notes: string | null;
  modelAnswerCached: string | null;
  status: AdminMmiContentStatus;
  sourceRow: number;
}>;

export type ParsedMmiWorkbook = Readonly<{
  stations: readonly WorkbookStationDraft[];
  panels: readonly WorkbookPanelDraft[];
  issues: readonly WorkbookImportIssue[];
}>;

type SpreadsheetRow = Readonly<{ row: number; values: Readonly<Record<string, string>> }>;
type ZipEntry = Readonly<{ name: string; method: number; compressed: Uint8Array; uncompressedSize: number }>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function issue(
  issues: WorkbookImportIssue[],
  sheet: WorkbookImportIssue['sheet'],
  row: number,
  severity: WorkbookImportIssue['severity'],
  message: string,
): void {
  issues.push(Object.freeze({ sheet, row, severity, message }));
}

function text(value: string | undefined): string {
  return value?.trim() ?? '';
}

function optionalText(value: string | undefined): string | null {
  const normalized = text(value);
  return normalized.length === 0 ? null : normalized;
}

function tags(value: string | undefined): readonly string[] {
  return Object.freeze(text(value).split(',').map(tag => tag.trim().toLowerCase()).filter(Boolean));
}

function category(value: string | undefined, row: number, issues: WorkbookImportIssue[]): string {
  const original = text(value);
  const mapped = new Map<string, string>([
    ['ethics', 'ethics'], ['professionalism', 'ethics'], ['motivation', 'motivation'], ['personal statement', 'motivation'],
    ['nhs hot topics', 'nhs'], ['nhs & healthcare', 'nhs'], ['task prioritisation', 'teamwork'], ['communication', 'scenarios'],
  ]).get(original.toLowerCase());
  if (mapped) return mapped;
  issue(issues, 'stations', row, 'warning', `Category ${original || '(empty)'} is retained as supplied.`);
  return original;
}

function difficulty(value: string | undefined): AdminMmiDifficulty | null {
  const normalized = text(value).toLowerCase();
  if (normalized === 'foundation' || normalized === 'easy') return 'foundation';
  if (normalized === 'intermediate' || normalized === 'medium') return 'intermediate';
  return normalized === 'advanced' || normalized === 'hard' ? 'advanced' : null;
}

function asAction(value: string | undefined): QuestionAction | null {
  const normalized = text(value).toLowerCase();
  if (normalized.length === 0 || normalized === 'upsert') return 'upsert';
  return normalized === 'remove' || normalized === 'replace' ? normalized : null;
}

function columnIndex(reference: string): number {
  if (!/^[A-XFD]+$/.test(reference)) return -1;
  let result = 0;
  for (const character of reference) result = result * 26 + character.charCodeAt(0) - 64;
  return result - 1;
}

function attribute(attributes: string, name: string): string | null {
  return new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes)?.[1] ?? null;
}

function decodeXml(value: string): string {
  return value.replace(/&(?:amp|lt|gt|quot|apos);|&#(?:x[0-9a-fA-F]+|\d+);/g, token => {
    if (token === '&amp;') return '&';
    if (token === '&lt;') return '<';
    if (token === '&gt;') return '>';
    if (token === '&quot;') return '"';
    if (token === '&apos;') return "'";
    const numeric = token.slice(2, -1);
    const point = numeric.startsWith('x') ? Number.parseInt(numeric.slice(1), 16) : Number.parseInt(numeric, 10);
    return Number.isSafeInteger(point) ? String.fromCodePoint(point) : token;
  });
}

function xmlText(value: string): string {
  return decodeXml(value.replace(/<[^>]+>/g, ''));
}

function uint32(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0, true);
}

function uint16(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 2).getUint16(0, true);
}

async function inflate(entry: ZipEntry): Promise<Uint8Array> {
  if (entry.method === 0) return entry.compressed;
  if (entry.method !== 8 || typeof DecompressionStream === 'undefined') {
    throw new Error('This runtime cannot read compressed Excel workbooks.');
  }
  const compressed = entry.compressed.slice().buffer as ArrayBuffer;
  const reader = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    length += next.value.length;
    if (length > entry.uncompressedSize || length > MAX_UNCOMPRESSED_BYTES) {
      await reader.cancel();
      throw new Error('Excel workbook data is invalid or too large.');
    }
    chunks.push(next.value);
  }
  if (length !== entry.uncompressedSize) {
    throw new Error('Excel workbook data is invalid or too large.');
  }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return result;
}

function readZip(bytes: Uint8Array): readonly ZipEntry[] {
  if (bytes.length > MAX_WORKBOOK_BYTES) throw new Error('Excel workbooks must be 20 MB or smaller.');
  const minimumEndOffset = Math.max(0, bytes.length - 65_557);
  let endOffset = -1;
  for (let index = bytes.length - 22; index >= minimumEndOffset; index -= 1) {
    if (uint32(bytes, index) === 0x06054b50) { endOffset = index; break; }
  }
  if (endOffset < 0) throw new Error('This file is not a valid Excel workbook.');
  const count = uint16(bytes, endOffset + 10);
  const directorySize = uint32(bytes, endOffset + 12);
  const directoryOffset = uint32(bytes, endOffset + 16);
  if (count > 100 || directoryOffset + directorySize > endOffset) throw new Error('Excel workbook has unsupported ZIP metadata.');
  const entries: ZipEntry[] = [];
  let totalUncompressed = 0;
  let cursor = directoryOffset;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > bytes.length || uint32(bytes, cursor) !== 0x02014b50) throw new Error('Excel workbook ZIP directory is invalid.');
    const flags = uint16(bytes, cursor + 8);
    const method = uint16(bytes, cursor + 10);
    const compressedSize = uint32(bytes, cursor + 20);
    const uncompressedSize = uint32(bytes, cursor + 24);
    const nameSize = uint16(bytes, cursor + 28);
    const extraSize = uint16(bytes, cursor + 30);
    const commentSize = uint16(bytes, cursor + 32);
    const localOffset = uint32(bytes, cursor + 42);
    if ((flags & 1) !== 0 || uncompressedSize > MAX_UNCOMPRESSED_BYTES || cursor + 46 + nameSize + extraSize + commentSize > bytes.length) {
      throw new Error('Excel workbook contains unsupported or oversized data.');
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_UNCOMPRESSED_BYTES) throw new Error('Excel workbook data is too large.');
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameSize));
    if (localOffset + 30 > bytes.length || uint32(bytes, localOffset) !== 0x04034b50) throw new Error('Excel workbook ZIP entry is invalid.');
    const localNameSize = uint16(bytes, localOffset + 26);
    const localExtraSize = uint16(bytes, localOffset + 28);
    const dataOffset = localOffset + 30 + localNameSize + localExtraSize;
    if (dataOffset + compressedSize > bytes.length) throw new Error('Excel workbook ZIP entry is truncated.');
    entries.push(Object.freeze({ name, method, compressed: bytes.slice(dataOffset, dataOffset + compressedSize), uncompressedSize }));
    cursor += 46 + nameSize + extraSize + commentSize;
  }
  return Object.freeze(entries);
}

async function zipText(entries: readonly ZipEntry[], name: string): Promise<string> {
  const entry = entries.find(item => item.name === name);
  if (!entry) throw new Error(`Excel workbook is missing ${name}.`);
  return decoder.decode(await inflate(entry));
}

function sharedStrings(xml: string): readonly string[] {
  return Object.freeze([...xml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)].map(match => xmlText(match[1])));
}

function sheetPaths(workbookXml: string, relationshipsXml: string): ReadonlyMap<string, string> {
  const targets = new Map<string, string>();
  for (const match of relationshipsXml.matchAll(/<Relationship\b([^>]*)\/?>(?:<\/Relationship>)?/g)) {
    const id = attribute(match[1], 'Id'); const target = attribute(match[1], 'Target');
    if (id && target) targets.set(id, target.replace(/^\//, '').replace(/^xl\//, ''));
  }
  const paths = new Map<string, string>();
  for (const match of workbookXml.matchAll(/<sheet\b([^>]*)\/?>(?:<\/sheet>)?/g)) {
    const sheetName = attribute(match[1], 'name'); const relationshipId = attribute(match[1], 'r:id');
    if (!sheetName || !relationshipId) continue;
    const name = sheetName.toLowerCase();
    const target = targets.get(relationshipId);
    if (WORKSHEET_NAMES.has(name) && target) paths.set(name, `xl/${target}`);
  }
  return paths;
}

function parseSheet(xml: string, strings: readonly string[]): readonly SpreadsheetRow[] {
  const rows: SpreadsheetRow[] = [];
  for (const rowMatch of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const number = Number.parseInt(/\br="(\d+)"/.exec(rowMatch[1])?.[1] ?? '', 10);
    if (!Number.isSafeInteger(number)) continue;
    const cells: string[] = [];
    for (const cellMatch of rowMatch[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const reference = attribute(cellMatch[1], 'r')?.match(/^([A-Z]+)\d+$/)?.[1];
      if (!reference) continue;
      const position = columnIndex(reference);
      if (position < 0) continue;
      const type = attribute(cellMatch[1], 't');
      const body = cellMatch[2] ?? '';
      const value = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? '';
      const inline = /<is>([\s\S]*?)<\/is>/.exec(body)?.[1];
      cells[position] = type === 's' ? strings[Number.parseInt(value, 10)] ?? '' : type === 'inlineStr' ? xmlText(inline ?? '') : xmlText(value);
    }
    rows.push(Object.freeze({ row: number, values: Object.freeze(Object.fromEntries([...cells].map((value, index) => [String(index), value ?? '']))) }));
  }
  return Object.freeze(rows);
}

function records(rows: readonly SpreadsheetRow[], sheet: WorkbookSheet, issues: WorkbookImportIssue[]): readonly SpreadsheetRow[] {
  const populatedRows = rows.filter(row => Object.values(row.values).some(value => text(value).length > 0));
  const header = populatedRows[0];
  if (!header) { issue(issues, sheet, 1, 'error', 'Sheet is empty.'); return []; }
  const names = Object.values(header.values).map(value => text(value).toLowerCase());
  const duplicate = names.find((name, index) => name.length > 0 && names.indexOf(name) !== index);
  if (duplicate) { issue(issues, sheet, header.row, 'error', `Duplicate column: ${duplicate}.`); return []; }
  return Object.freeze(populatedRows.slice(1).map(row => Object.freeze({
    row: row.row,
    values: Object.freeze(Object.fromEntries(names.map((name, index) => [name, row.values[String(index)] ?? '']))),
  })).filter(row => text(row.values[names[0]]) !== names[0]));
}

function criterion(row: SpreadsheetRow, issues: WorkbookImportIssue[]): AdminMmiCriterionDraft | null {
  const criterionId = text(row.values.criterion_id);
  const weight = Number(row.values.weight);
  if (!criterionId) return null;
  if (!criterionId || !text(row.values.bullet_text) || !Number.isFinite(weight) || weight < 0.001 || weight > 99_999.999) {
    issue(issues, 'marking_criteria', row.row, 'error', 'Criteria need an ID, bullet text, and a weight from 0.001 to 99999.999.');
    return null;
  }
  return Object.freeze({ criterionId, order: 0, bulletText: text(row.values.bullet_text), domain: optionalText(row.values.domain)?.toLowerCase() ?? null, sourceWeight: weight });
}

function sameRow(left: SpreadsheetRow, right: SpreadsheetRow): boolean {
  const names = new Set([...Object.keys(left.values), ...Object.keys(right.values)]);
  return [...names].every(name => text(left.values[name]) === text(right.values[name]));
}

function emptyStation(stationId: string): AdminMmiStationDraft {
  return Object.freeze({ stationId, expectedVersion: null, category: '', topic: '', difficulty: 'foundation', universityTags: Object.freeze([]), prepTimeSec: 60, imageUrl: null, scenarioText: '', questions: Object.freeze([]) });
}

export async function parseMmiWorkbook(bytes: ArrayBuffer): Promise<ParsedMmiWorkbook> {
  const issues: WorkbookImportIssue[] = [];
  let entries: readonly ZipEntry[];
  try { entries = readZip(new Uint8Array(bytes)); } catch (error) {
    const fileIssue: WorkbookImportIssue = Object.freeze({ sheet: 'workbook', row: 1, severity: 'error', message: error instanceof Error ? error.message : 'Unable to read this Excel workbook.' });
    return Object.freeze({ stations: Object.freeze([]), panels: Object.freeze([]), issues: Object.freeze([fileIssue]) });
  }
  try {
    const [workbookXml, relationshipXml, sharedXml] = await Promise.all([
      zipText(entries, 'xl/workbook.xml'), zipText(entries, 'xl/_rels/workbook.xml.rels'),
      entries.some(entry => entry.name === 'xl/sharedStrings.xml') ? zipText(entries, 'xl/sharedStrings.xml') : Promise.resolve('<sst/>'),
    ]);
    const paths = sheetPaths(workbookXml, relationshipXml);
    for (const name of REQUIRED_SHEETS) if (!paths.has(name)) issue(issues, name, 1, 'error', `Missing required ${name} sheet.`);
    if (issues.some(item => item.severity === 'error')) return Object.freeze({ stations: Object.freeze([]), panels: Object.freeze([]), issues: Object.freeze(issues) });
    const strings = sharedStrings(sharedXml);
    const sheets = new Map<WorkbookSheet, readonly SpreadsheetRow[]>();
    for (const [name, path] of paths) sheets.set(name as WorkbookSheet, records(parseSheet(await zipText(entries, path), strings), name as WorkbookSheet, issues));
    const stationRows = sheets.get('stations') ?? [];
    const questionRows = sheets.get('sub_questions') ?? [];
    const criterionRows = sheets.get('marking_criteria') ?? [];
    const panelRows = sheets.get('panel_questions') ?? [];
    const criteria = new Map<string, { row: number; value: AdminMmiCriterionDraft }[]>();
    const seenCriteria = new Map<string, SpreadsheetRow>();
    const invalidCriterionQuestionIds = new Set<string>();
    const blockedStationIds = new Set<string>();
    for (const row of criterionRows) {
      const questionId = text(row.values.sub_q_id);
      const value = criterion(row, issues);
      if (!questionId) {
        if (value) issue(issues, 'marking_criteria', row.row, 'warning', 'Ignored criterion without a sub-question reference.');
        continue;
      }
      if (!value) { invalidCriterionQuestionIds.add(questionId); continue; }
      const prior = seenCriteria.get(value.criterionId);
      if (prior) {
        const equivalent = sameRow(prior, row);
        issue(issues, 'marking_criteria', row.row, equivalent ? 'warning' : 'error', `${equivalent ? 'Ignored an equivalent legacy duplicate' : 'Duplicate'} criterion ID ${value.criterionId}.`);
        if (!equivalent) {
          invalidCriterionQuestionIds.add(questionId);
          invalidCriterionQuestionIds.add(text(prior.values.sub_q_id));
        }
        continue;
      }
      seenCriteria.set(value.criterionId, row);
      const group = criteria.get(questionId) ?? []; group.push({ row: row.row, value }); criteria.set(questionId, group);
    }
    const questions = new Map<string, { row: SpreadsheetRow; action: QuestionAction; criteria: readonly { row: number; value: AdminMmiCriterionDraft }[] }[]>();
    const removals = new Map<string, string[]>();
    const seenQuestions = new Map<string, SpreadsheetRow>();
    const questionStations = new Map<string, string>();
    const questionActions = new Map<string, QuestionAction>();
    for (const row of questionRows) {
      const stationId = text(row.values.station_id); const questionId = text(row.values.sub_q_id); const action = asAction(row.values.action);
      if (!stationId || !questionId || action === null) {
        if (stationId) blockedStationIds.add(stationId);
        issue(issues, 'sub_questions', row.row, 'error', 'Questions need station_id, sub_q_id, and a supported action.');
        continue;
      }
      const duplicate = seenQuestions.get(questionId);
      if (duplicate) {
        const equivalent = sameRow(duplicate, row);
        issue(issues, 'sub_questions', row.row, equivalent ? 'warning' : 'error', `${equivalent ? 'Ignored an equivalent legacy duplicate' : 'Duplicate'} sub-question ID ${questionId}.`);
        if (!equivalent) {
          blockedStationIds.add(stationId);
          blockedStationIds.add(text(duplicate.values.station_id));
        }
        continue;
      }
      seenQuestions.set(questionId, row);
      questionStations.set(questionId, stationId);
      questionActions.set(questionId, action);
      if (action === 'remove') { removals.set(stationId, [...(removals.get(stationId) ?? []), questionId]); continue; }
      const order = Number(row.values.order);
      if (!Number.isInteger(order) || order < 1 || order > 5 || !text(row.values.question_text)) {
        blockedStationIds.add(stationId);
        issue(issues, 'sub_questions', row.row, 'error', 'Upserted questions need an order from 1 to 5 and question text.');
        continue;
      }
      if (action === 'replace') removals.set(stationId, [...(removals.get(stationId) ?? []), questionId]);
      const group = questions.get(stationId) ?? []; group.push({ row, action, criteria: Object.freeze(criteria.get(questionId) ?? []) }); questions.set(stationId, group);
    }
    for (const questionId of invalidCriterionQuestionIds) {
      const stationId = questionStations.get(questionId);
      if (stationId && questionActions.get(questionId) !== 'remove') blockedStationIds.add(stationId);
      else issue(issues, 'marking_criteria', 1, 'warning', `Ignored invalid or orphaned criterion reference ${questionId}.`);
    }
    for (const questionId of criteria.keys()) {
      if (!questionStations.has(questionId)) issue(issues, 'marking_criteria', 1, 'warning', `Ignored orphaned criterion reference ${questionId}.`);
    }
    const firstStationRows = new Map<string, SpreadsheetRow>();
    for (const row of stationRows) {
      const stationId = text(row.values.station_id);
      if (!stationId) continue;
      const first = firstStationRows.get(stationId);
      if (!first) { firstStationRows.set(stationId, row); continue; }
      const equivalent = sameRow(first, row);
      issue(issues, 'stations', row.row, equivalent ? 'warning' : 'error', `${equivalent ? 'Ignored an equivalent legacy duplicate' : 'Duplicate'} station ID ${stationId}.`);
      if (!equivalent) blockedStationIds.add(stationId);
    }
    const stations: WorkbookStationDraft[] = [];
    for (const row of stationRows) {
      const stationId = text(row.values.station_id); const requested = text(row.values.action).toLowerCase(); const status = text(row.values.status).toLowerCase();
      if (!stationId) { issue(issues, 'stations', row.row, 'error', 'Stations need a station_id.'); continue; }
      if (firstStationRows.get(stationId) !== row) continue;
      if (blockedStationIds.has(stationId)) {
        issue(issues, 'stations', row.row, 'error', 'Skipped station because the workbook contains conflicting or invalid content rows.');
        continue;
      }
      const archive = requested === 'archive';
      if (!archive && requested.length === 0 && status === 'archived') {
        issue(issues, 'stations', row.row, 'warning', 'Status archived is metadata only. Use action=archive to retire this station.');
      }
      if (!archive && requested && requested !== 'upsert') { issue(issues, 'stations', row.row, 'error', 'Station action must be upsert or archive.'); continue; }
      if (archive) {
        const archivedStation: WorkbookStationDraft = Object.freeze({ station: emptyStation(stationId), action: 'archive', removeQuestionIds: Object.freeze([]), sourceRow: row.row, sourceRows: Object.freeze([Object.freeze({ sheet: 'stations', row: row.row })]) });
        stations.push(archivedStation);
        continue;
      }
      const level = difficulty(row.values.difficulty);
      if (!level || !text(row.values.category) || !text(row.values.topic)) { issue(issues, 'stations', row.row, 'error', 'Stations need category, topic, and a supported difficulty.'); continue; }
      if (!text(row.values.scenario_text)) issue(issues, 'stations', row.row, 'warning', 'Scenario text is empty. This station can be saved as a draft but cannot be published.');
      const incomingQuestions = questions.get(stationId) ?? [];
      const draftedQuestions: AdminMmiQuestionDraft[] = [];
      const sources: WorkbookSourceRow[] = [{ sheet: 'stations', row: row.row }];
      for (const incoming of incomingQuestions) {
        const questionCriteria = incoming.criteria.map((item, index) => Object.freeze({ ...item.value, order: index + 1 }));
        if (!questionCriteria.length) issue(issues, 'sub_questions', incoming.row.row, 'warning', 'No rubric rows were supplied. Existing criteria are retained for a current question.');
        draftedQuestions.push(Object.freeze({ subQuestionId: text(incoming.row.values.sub_q_id), order: Number(incoming.row.values.order), questionText: text(incoming.row.values.question_text), timeLimitSec: 120, modelAnswerCached: optionalText(incoming.row.values.model_answer_cached), criteria: Object.freeze(questionCriteria) }));
        sources.push({ sheet: 'sub_questions', row: incoming.row.row }, ...incoming.criteria.map(item => ({ sheet: 'marking_criteria' as const, row: item.row })));
      }
      const imageUrl = optionalText(row.values.image_url);
      stations.push(Object.freeze({ station: Object.freeze({ stationId, expectedVersion: null, category: category(row.values.category, row.row, issues), topic: text(row.values.topic), difficulty: level, universityTags: tags(row.values.uni_tags), prepTimeSec: 60, imageUrl: imageUrl?.toLowerCase() === 'draft' ? null : imageUrl, scenarioText: text(row.values.scenario_text), questions: Object.freeze(draftedQuestions) }), action: 'upsert', removeQuestionIds: Object.freeze(removals.get(stationId) ?? []), sourceRow: row.row, sourceRows: Object.freeze(sources) }));
    }
    if (stations.length > 250) issue(issues, 'workbook', 1, 'error', 'Workbooks may contain at most 250 stations.');
    const panels: WorkbookPanelDraft[] = [];
    const panelIds = new Set<string>();
    for (const row of panelRows) {
      const questionId = text(row.values.question_id);
      const level = difficulty(row.values.difficulty);
      const status = text(row.values.status).toLowerCase() || 'draft';
      if (!questionId || !text(row.values.question_text) || !text(row.values.station_type) || !text(row.values.topic) || !level || !['draft', 'published', 'archived'].includes(status)) {
        issue(issues, 'panel_questions', row.row, 'error', 'Panel questions need an ID, prompt, station type, topic, supported difficulty, and status.');
        continue;
      }
      if (panelIds.has(questionId)) { issue(issues, 'panel_questions', row.row, 'error', `Duplicate panel question ID ${questionId}.`); continue; }
      panelIds.add(questionId);
      panels.push(Object.freeze({ questionId, questionText: text(row.values.question_text), stationType: text(row.values.station_type), topic: text(row.values.topic), difficulty: level, universityTags: tags(row.values.uni_tags), notes: optionalText(row.values.panel_notes) ?? optionalText(row.values.notes), modelAnswerCached: optionalText(row.values.model_answer_cached), status: status as AdminMmiContentStatus, sourceRow: row.row }));
    }
    return Object.freeze({ stations: Object.freeze(stations), panels: Object.freeze(panels), issues: Object.freeze(issues) });
  } catch (error) {
    issue(issues, 'workbook', 1, 'error', error instanceof Error ? error.message : 'Unable to read this Excel workbook.');
    return Object.freeze({ stations: Object.freeze([]), panels: Object.freeze([]), issues: Object.freeze(issues) });
  }
}
