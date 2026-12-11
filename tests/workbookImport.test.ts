import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { parseMmiWorkbook } from '../src/features/workbookImport/workbook';

type ZipEntry = Readonly<{ name: string; value: string }>;

function xlsx(entries: readonly ZipEntry[]): ArrayBuffer {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const original = encoder.encode(entry.value);
    const compressed = new Uint8Array(deflateRawSync(original));
    const local = new Uint8Array(30 + name.length + compressed.length);
    const view = new DataView(local.buffer);
    view.setUint32(0, 0x04034b50, true); view.setUint16(4, 20, true); view.setUint16(8, 8, true);
    view.setUint32(18, compressed.length, true); view.setUint32(22, original.length, true);
    view.setUint16(26, name.length, true); local.set(name, 30); local.set(compressed, 30 + name.length);
    chunks.push(local);
    const directory = new Uint8Array(46 + name.length);
    const directoryView = new DataView(directory.buffer);
    directoryView.setUint32(0, 0x02014b50, true); directoryView.setUint16(4, 20, true); directoryView.setUint16(6, 20, true); directoryView.setUint16(10, 8, true);
    directoryView.setUint32(20, compressed.length, true); directoryView.setUint32(24, original.length, true); directoryView.setUint16(28, name.length, true); directoryView.setUint32(42, offset, true);
    directory.set(name, 46); central.push(directory); offset += local.length;
  }
  const centralSize = central.reduce((size, chunk) => size + chunk.length, 0);
  const result = new Uint8Array(offset + centralSize + 22);
  let index = 0;
  for (const chunk of chunks) { result.set(chunk, index); index += chunk.length; }
  for (const chunk of central) { result.set(chunk, index); index += chunk.length; }
  const end = new DataView(result.buffer, index, 22);
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true); end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
  return result.buffer;
}

function workbook(status = 'draft', action = 'upsert', questionAction = 'upsert', criterionWeight = '1', duplicateTopic?: string): ArrayBuffer {
  const rels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
    <Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Target="worksheets/sheet3.xml"/>
  </Relationships>`;
  const book = `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>
    <sheet name="stations" sheetId="1" r:id="rId1"/><sheet name="sub_questions" sheetId="2" r:id="rId2"/><sheet name="marking_criteria" sheetId="3" r:id="rId3"/>
  </sheets></workbook>`;
  const row = (rowNumber: number, cells: readonly string[]) => `<row r="${rowNumber}">${cells.map((cell, index) => `<c r="${String.fromCharCode(65 + index)}${rowNumber}" t="inlineStr"><is><t>${cell}</t></is></c>`).join('')}</row>`;
  const dataRow = (rowNumber: number, values: readonly (string | null)[]) => `<row r="${rowNumber}">${values.map((cell, index) => cell === null ? `<c r="${String.fromCharCode(65 + index)}${rowNumber}"/>` : `<c r="${String.fromCharCode(65 + index)}${rowNumber}" t="inlineStr"><is><t>${cell}</t></is></c>`).join('')}</row>`;
  const sheet = (headers: readonly string[], values: readonly (string | null)[]) => `<?xml version="1.0"?><worksheet><sheetData>${row(1, headers)}${dataRow(2, values)}</sheetData></worksheet>`;
  const stationHeaders = ['station_id', 'category', 'topic', 'difficulty', 'uni_tags', 'image_url', 'scenario_text', 'status', 'action'];
  const stationValues: readonly (string | null)[] = ['MMI_001', 'Ethics', 'Consent', 'Foundation', 'nus', null, 'Scenario', status, action];
  const stationSheet = duplicateTopic === undefined ? sheet(stationHeaders, stationValues) : `<?xml version="1.0"?><worksheet><sheetData>${row(1, stationHeaders)}${dataRow(2, stationValues)}${dataRow(3, [...stationValues.slice(0, 2), duplicateTopic, ...stationValues.slice(3)])}</sheetData></worksheet>`;
  return xlsx([
    { name: 'xl/workbook.xml', value: book }, { name: 'xl/_rels/workbook.xml.rels', value: rels },
    { name: 'xl/worksheets/sheet1.xml', value: stationSheet },
    { name: 'xl/worksheets/sheet2.xml', value: sheet(['station_id', 'sub_q_id', 'order', 'question_text', 'time_limit_sec', 'model_answer_cached', 'action'], ['MMI_001', 'MMI_001_Q1', '1', 'Question', '120', 'Answer', questionAction]) },
    { name: 'xl/worksheets/sheet3.xml', value: sheet(['sub_q_id', 'criterion_id', 'bullet_text', 'weight', 'domain'], ['MMI_001_Q1', 'MMI_001_Q1_C1', 'Criterion', criterionWeight, 'communication']) },
  ]);
}

describe('parseMmiWorkbook', () => {
  it('reads an existing workbook station with source rows and a draft payload', async () => {
    const result = await parseMmiWorkbook(workbook());
    expect(result.issues).toEqual([]);
    expect(result.stations).toHaveLength(1);
    expect(result.stations[0]).toMatchObject({
      action: 'upsert', removeQuestionIds: [], sourceRow: 2,
      station: { stationId: 'MMI_001', expectedVersion: null, difficulty: 'foundation', questions: [{ subQuestionId: 'MMI_001_Q1', order: 1 }] },
    });
  });

  it('requires an explicit archive action and does not treat status metadata as deletion', async () => {
    const statusOnly = await parseMmiWorkbook(workbook('archived', ''));
    const archived = await parseMmiWorkbook(workbook('archived', 'archive'));

    expect(statusOnly.stations[0].action).toBe('upsert');
    expect(statusOnly.issues).toContainEqual(expect.objectContaining({ severity: 'warning', message: expect.stringContaining('action=archive') }));
    expect(archived.stations[0]).toMatchObject({ action: 'archive', removeQuestionIds: [], station: { stationId: 'MMI_001', questions: [] } });
  });

  it('represents a replacement as an upsert plus an explicit removal of the stable question ID', async () => {
    const result = await parseMmiWorkbook(workbook('draft', 'upsert', 'replace'));

    expect(result.stations[0]).toMatchObject({
      action: 'upsert', removeQuestionIds: ['MMI_001_Q1'],
      station: { questions: [{ subQuestionId: 'MMI_001_Q1', questionText: 'Question' }] },
    });
  });

  it('blocks the whole station when one of its rubric rows is invalid', async () => {
    const result = await parseMmiWorkbook(workbook('draft', 'upsert', 'upsert', '0'));

    expect(result.stations).toEqual([]);
    expect(result.issues).toContainEqual(expect.objectContaining({
      sheet: 'stations', severity: 'error', message: expect.stringContaining('invalid content'),
    }));
  });

  it('blocks a station when duplicate station rows conflict', async () => {
    const result = await parseMmiWorkbook(workbook('draft', 'upsert', 'upsert', '1', 'Different topic'));

    expect(result.stations).toEqual([]);
    expect(result.issues).toContainEqual(expect.objectContaining({
      sheet: 'stations', row: 3, severity: 'error', message: expect.stringContaining('Duplicate station ID'),
    }));
  });
});
