import { describe, expect, it, vi } from 'vitest';
import {
  WorkbookImportApiError,
  createWorkbookImportApi,
  type WorkbookImportChange,
} from '../src/features/workbookImport/client';
import type { AdminMmiRpcResult } from '../src/features/adminMmi/types';

const station = {
  stationId: 'MMI_201', expectedVersion: null, category: 'ethics', topic: 'Consent',
  difficulty: 'intermediate' as const, universityTags: ['all'], prepTimeSec: 60 as const,
  imageUrl: null, scenarioText: 'A candidate faces a consent issue.', questions: [],
};
const changes: readonly WorkbookImportChange[] = [{
  station, action: 'upsert', removeQuestionIds: [], sourceRow: 2,
}];
const batchId = '11111111-1111-4111-8111-111111111111';
const timestamp = '2026-12-11T12:00:00.000Z';
const result = {
  id: batchId, label: 'Medicine December', status: 'draft', createdAt: timestamp,
  entries: [{ stationId: 'MMI_201', change: 'new', version: null, details: ['New station'] }],
};

function rpcClient(values: readonly AdminMmiRpcResult[]) {
  const queue = [...values];
  return { rpc: vi.fn(async (): Promise<AdminMmiRpcResult> => queue.shift() ?? { data: null, error: { code: 'missing' } }) };
}

describe('workbook import client', () => {
  it('sends the exact changes to preview and saves the reviewed preview as a draft batch', async () => {
    const client = rpcClient([
      { data: result.entries, error: null },
      { data: result, error: null },
    ]);
    const api = createWorkbookImportApi(client);

    const preview = await api.preview(changes);
    await expect(api.saveDraft(changes, preview, 'Medicine December', batchId)).resolves.toEqual(result);

    expect(client.rpc).toHaveBeenNthCalledWith(1, 'preview_mmi_workbook', { p_changes: changes });
    expect(client.rpc).toHaveBeenNthCalledWith(2, 'save_mmi_workbook_draft', {
      p_changes: changes, p_preview: preview, p_label: 'Medicine December', p_request_id: batchId,
    });
  });

  it('lists saved batches, rechecks the selected draft and publishes it', async () => {
    const published = { ...result, status: 'published' };
    const client = rpcClient([
      { data: [result], error: null },
      { data: result.entries, error: null },
      { data: published, error: null },
    ]);
    const api = createWorkbookImportApi(client);

    await expect(api.listBatches()).resolves.toEqual([result]);
    await expect(api.previewBatch(batchId)).resolves.toEqual(result.entries);
    await expect(api.publish(batchId)).resolves.toEqual(published);
    expect(client.rpc).toHaveBeenNthCalledWith(1, 'list_mmi_workbook_batches');
    expect(client.rpc).toHaveBeenNthCalledWith(2, 'preview_mmi_workbook_batch', { p_batch_id: batchId });
    expect(client.rpc).toHaveBeenNthCalledWith(3, 'publish_mmi_workbook_batch', { p_batch_id: batchId });
  });

  it('rejects malformed server data and maps batch conflicts for the screen', async () => {
    await expect(createWorkbookImportApi(rpcClient([{ data: [{ stationId: 'MMI_201', change: 'new' }], error: null }])).preview(changes))
      .rejects.toMatchObject({ kind: 'invalid_response' });
    await expect(createWorkbookImportApi(rpcClient([{ data: null, error: { code: '40001' } }])).publish(batchId))
      .rejects.toEqual(new WorkbookImportApiError('conflict'));
  });
});
