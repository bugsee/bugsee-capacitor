import { describe, expect, it } from 'vitest';
import { reportActions } from './reports';
import { checkCatalogue } from './types';
import type { ReportApi } from 'bugsee-capacitor';

function fake(reject?: unknown) {
  const calls: unknown[][] = [];
  const api: ReportApi = {
    upload: (...a) => (calls.push(['upload', ...a]), reject ? Promise.reject(reject) : Promise.resolve()),
    showReportDialog: (...a) => (calls.push(['showReportDialog', ...a]), Promise.resolve()),
  };
  return { api, calls };
}
const byId = (id: string) => reportActions.find((a) => a.id === id)!;

describe('report actions', () => {
  it('are a well-formed catalogue and each call text names what it calls', async () => {
    expect(checkCatalogue(reportActions)).toEqual([]);
    for (const action of reportActions) {
      const { api, calls } = fake();
      await action.run(api);
      expect(action.call, action.id).toContain(`Bugsee.${calls[0]![0] as string}(`);
    }
  });
  it('the upload actions send what their call text shows', async () => {
    const { api, calls } = fake();
    await byId('upload').run(api);
    await byId('upload-no-video').run(api);
    expect(calls[0]).toEqual(['upload', 'Playground report', 'Filed from code, no dialog', { severity: 3, labels: ['playground', 'demo'] }]);
    expect(calls[1]).toEqual(['upload', 'Playground report, no video', 'The video is left out', { videoIncluded: false }]);
  });
  it('the dialog actions send what their call text shows', async () => {
    const { api, calls } = fake();
    await byId('dialog').run(api);
    await byId('dialog-prefilled').run(api);
    expect(calls[0]).toEqual(['showReportDialog']);
    expect(calls[1]![1]).toEqual({ summary: 'Pre-filled summary', description: 'Pre-filled description', severity: 4, labels: ['playground'] });
  });
  it('the bad-severity action shows the reject code instead of throwing', async () => {
    const { api } = fake(Object.assign(new Error('x'), { code: 'bugsee.upload.invalid' }));
    expect(await byId('upload-invalid').run(api)).toBe('bugsee.upload.invalid');
  });
});
