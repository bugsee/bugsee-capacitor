import { describe, expect, it } from 'vitest';
import { reportActions } from './reports';
import { checkCatalogue } from './types';
import type { ReportApi, ReportHandler, ReportHandlerApi } from '@bugsee/capacitor';

function makeHandle(calls: unknown[][]) {
  const rec = (name: string) => (...a: unknown[]) => (calls.push([`handle.${name}`, ...a]), Promise.resolve());
  return {
    setSummary: rec('setSummary'), setSeverity: rec('setSeverity'), addDataAttachment: rec('addDataAttachment'), upload: rec('upload'), discard: rec('discard'),
  };
}

function fake(reject?: unknown) {
  const calls: unknown[][] = [];
  const api: ReportApi & ReportHandlerApi = {
    setReportHandler: (...a) => (calls.push(['setReportHandler', ...a]), reject ? Promise.reject(reject) : Promise.resolve()),
    upload: (...a) => (calls.push(['upload', ...a]), reject ? Promise.reject(reject) : Promise.resolve()),
    showReportDialog: (...a) => (calls.push(['showReportDialog', ...a]), Promise.resolve()),
    notify: (...a) => (calls.push(['notify', ...a]), reject ? Promise.reject(reject) : Promise.resolve()),
    createReport: async (...a) => {
      calls.push(['createReport', ...a]);
      if (reject) throw reject;
      return makeHandle(calls) as never;
    },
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
  it('the notify actions send what their call text shows', async () => {
    const { api, calls } = fake();
    await byId('notify').run(api);
    await byId('notify-title-only').run(api);
    expect(calls[0]).toEqual(['notify', 'Playground notification', { body: 'Sent from code, no report', severity: 2, fields: { screen: 'Reports', build: 'demo' }, urgent: true }]);
    expect(calls[1]).toEqual(['notify', 'Playground ping']);
  });
  it('the blank-title action shows the reject code', async () => {
    const { api } = fake(Object.assign(new Error('x'), { code: 'bugsee.notify.invalid' }));
    expect(await byId('notify-invalid').run(api)).toBe('bugsee.notify.invalid');
  });
  it('the created-report actions drive the handle in the order their call text shows', async () => {
    const up = fake();
    await byId('created-upload').run(up.api);
    expect(up.calls).toEqual([
      ['createReport', { timeToLiveMs: 60000 }],
      ['handle.setSummary', 'Created report'],
      ['handle.setSeverity', 2],
      ['handle.addDataAttachment', btoa('hello'), { name: 'notes.txt' }],
      ['handle.upload'],
    ]);
    const dis = fake();
    await byId('created-discard').run(dis.api);
    expect(dis.calls.map((c) => c[0])).toEqual(['createReport', 'handle.setSummary', 'handle.discard']);
  });
  it('the busy action shows the unavailable code and discards the first report', async () => {
    const calls: unknown[][] = [];
    let n = 0;
    const api = {
      createReport: async () => {
        n += 1;
        calls.push(['createReport', n]);
        if (n === 2) throw Object.assign(new Error('x'), { code: 'bugsee.createReport.unavailable' });
        return makeHandle(calls) as never;
      },
    } as unknown as ReportApi & ReportHandlerApi;
    expect(await byId('created-busy').run(api)).toBe('bugsee.createReport.unavailable');
    expect(calls).toEqual([['createReport', 1], ['createReport', 2], ['handle.discard']]);
  });
  it('the invalid action shows the reject code', async () => {
    const { api } = fake(Object.assign(new Error('x'), { code: 'bugsee.createReport.invalid' }));
    expect(await byId('created-invalid').run(api)).toBe('bugsee.createReport.invalid');
  });
  it('the handler actions set a handler that does what their call text says, then upload', async () => {
    const edit = fake();
    await byId('handler-redact').run(edit.api);
    expect(edit.calls.map((c) => c[0])).toEqual(['setReportHandler', 'upload']);
    expect(edit.calls[1]).toEqual(['upload', 'Original summary', 'Handler demo']);
    const seen: unknown[][] = [];
    const proxy = { setSummary: async (v: unknown) => void seen.push(['setSummary', v]), setAttribute: async (n: unknown, v: unknown) => void seen.push(['setAttribute', n, v]) };
    await (edit.calls[0]![1] as ReportHandler).onBeforeReportCreated!(proxy as never);
    expect(seen).toEqual([['setSummary', 'Edited by the handler'], ['setAttribute', 'handled', true]]);

    const boom = fake();
    await byId('handler-throws').run(boom.api);
    expect(boom.calls.map((c) => c[0])).toEqual(['setReportHandler', 'upload']);
    expect(() => (boom.calls[0]![1] as ReportHandler).onBeforeReportCreated!({} as never)).toThrow('redaction failed');

    const gone = fake();
    await byId('handler-remove').run(gone.api);
    expect(gone.calls).toEqual([['setReportHandler', null]]);
  });
  it('the empty-handler action shows the reject code', async () => {
    const { api, calls } = fake(Object.assign(new Error('x'), { code: 'bugsee.setReportHandler.invalid' }));
    expect(await byId('handler-invalid').run(api)).toBe('bugsee.setReportHandler.invalid');
    expect(calls).toEqual([['setReportHandler', {}]]);
  });
});
