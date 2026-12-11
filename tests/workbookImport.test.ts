import { describe, expect, it } from 'vitest';
import { parseMmiWorkbook } from '../src/features/workbookImport/workbook';
import { workbook } from './fixtures/mmiWorkbook';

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
    const statusOnly = await parseMmiWorkbook(workbook({ status: 'archived', action: '' }));
    const archived = await parseMmiWorkbook(workbook({ status: 'archived', action: 'archive' }));

    expect(statusOnly.stations[0].action).toBe('upsert');
    expect(statusOnly.issues).toContainEqual(expect.objectContaining({ severity: 'warning', message: expect.stringContaining('action=archive') }));
    expect(archived.stations[0]).toMatchObject({ action: 'archive', removeQuestionIds: [], station: { stationId: 'MMI_001', questions: [] } });
  });

  it('represents a replacement as an upsert plus an explicit removal of the stable question ID', async () => {
    const result = await parseMmiWorkbook(workbook({ questionAction: 'replace' }));

    expect(result.stations[0]).toMatchObject({
      action: 'upsert', removeQuestionIds: ['MMI_001_Q1'],
      station: { questions: [{ subQuestionId: 'MMI_001_Q1', questionText: 'Question' }] },
    });
  });

  it('blocks the whole station when one of its rubric rows is invalid', async () => {
    const result = await parseMmiWorkbook(workbook({ criterionWeight: '0' }));

    expect(result.stations).toEqual([]);
    expect(result.issues).toContainEqual(expect.objectContaining({
      sheet: 'stations', severity: 'error', message: expect.stringContaining('invalid content'),
    }));
  });

  it('blocks a station when duplicate station rows conflict', async () => {
    const result = await parseMmiWorkbook(workbook({ duplicateTopic: 'Different topic' }));

    expect(result.stations).toEqual([]);
    expect(result.issues).toContainEqual(expect.objectContaining({
      sheet: 'stations', row: 3, severity: 'error', message: expect.stringContaining('Duplicate station ID'),
    }));
  });
});
