import type { ReportApi, ReportHandlerApi } from '@bugsee/capacitor';
import type { Action } from './types';

const done = (): string => 'done';

export const reportActions: ReadonlyArray<Action<ReportApi & ReportHandlerApi>> = [
  {
    id: 'upload',
    title: 'Upload a report now',
    call: "Bugsee.upload('Playground report', 'Filed from code, no dialog', { severity: 3, labels: ['playground', 'demo'] })",
    expect: 'A report titled "Playground report" appears on the dashboard with severity 3 and the labels playground and demo. No UI is shown.',
    run: async (api) => (await api.upload('Playground report', 'Filed from code, no dialog', { severity: 3, labels: ['playground', 'demo'] }), done()),
  },
  {
    id: 'upload-no-video',
    title: 'Upload a report without the video',
    call: "Bugsee.upload('Playground report, no video', 'The video is left out', { videoIncluded: false })",
    expect: 'A report appears with its logs and events but without the video.',
    run: async (api) => (await api.upload('Playground report, no video', 'The video is left out', { videoIncluded: false }), done()),
  },
  {
    id: 'dialog',
    title: 'Open the report dialog',
    call: 'Bugsee.showReportDialog()',
    expect: 'The SDK report dialog opens on top of the app, with empty fields and the default severity.',
    run: async (api) => (await api.showReportDialog(), done()),
  },
  {
    id: 'dialog-prefilled',
    title: 'Open the report dialog, pre-filled',
    call: "Bugsee.showReportDialog({ summary: 'Pre-filled summary', description: 'Pre-filled description', severity: 4, labels: ['playground'] })",
    expect: 'The dialog opens with the summary and description filled in, severity 4 and the label playground.',
    run: async (api) =>
      (await api.showReportDialog({ summary: 'Pre-filled summary', description: 'Pre-filled description', severity: 4, labels: ['playground'] }), done()),
  },
  {
    id: 'upload-invalid',
    title: 'Upload with a bad severity',
    call: "Bugsee.upload('Bad severity', '', { severity: 9 })",
    expect: 'The call is refused with bugsee.upload.invalid before anything reaches the SDK; no report appears.',
    run: async (api) => {
      try {
        await api.upload('Bad severity', '', { severity: 9 });
        return 'accepted (unexpected)';
      } catch (caught) {
        return (caught as { code?: string }).code ?? 'rejected';
      }
    },
  },
  {
    id: 'notify',
    title: 'Send a notification (no report)',
    call: "Bugsee.notify('Playground notification', { body: 'Sent from code, no report', severity: 2, fields: { screen: 'Reports', build: 'demo' }, urgent: true })",
    expect: 'No report appears. The app\'s messaging integration (Slack, Teams) receives a message titled "Playground notification" with the body, severity 2 and the rows screen and build, shortly after (urgent skips the batch).',
    run: async (api) => (
      await api.notify('Playground notification', { body: 'Sent from code, no report', severity: 2, fields: { screen: 'Reports', build: 'demo' }, urgent: true }),
      done()
    ),
  },
  {
    id: 'notify-title-only',
    title: 'Send a title-only notification',
    call: "Bugsee.notify('Playground ping')",
    expect: 'The integration receives a message with only the title, delivered with the next batch.',
    run: async (api) => (await api.notify('Playground ping'), done()),
  },
  {
    id: 'notify-invalid',
    title: 'Send a notification with a blank title',
    call: "Bugsee.notify('   ')",
    expect: 'The call is refused with bugsee.notify.invalid before anything reaches the SDK; nothing is sent.',
    run: async (api) => {
      try {
        await api.notify('   ');
        return 'accepted (unexpected)';
      } catch (caught) {
        return (caught as { code?: string }).code ?? 'rejected';
      }
    },
  },
  {
    id: 'created-upload',
    title: 'Create a report, fill it, attach data and upload',
    call: "Bugsee.createReport({ timeToLiveMs: 60000 }) then setSummary, setSeverity, addDataAttachment, upload",
    expect: 'A report titled "Created report" with severity 2 and the attachment notes.txt (the text "hello") appears on the dashboard.',
    run: async (api) => {
      const report = await api.createReport({ timeToLiveMs: 60000 });
      try {
        await report.setSummary('Created report');
        await report.setSeverity(2);
        await report.addDataAttachment(btoa('hello'), { name: 'notes.txt' });
        await report.upload();
      } catch (caught) {
        await report.discard(); // a failed step must not leave the one outstanding report held
        throw caught;
      }
      return done();
    },
  },
  {
    id: 'created-discard',
    title: 'Create a report and discard it',
    call: "Bugsee.createReport() then setSummary, discard",
    expect: 'No report appears. A second tap works at once (the handle was released).',
    run: async (api) => {
      const report = await api.createReport();
      try {
        await report.setSummary('Discarded report');
      } finally {
        await report.discard();
      }
      return done();
    },
  },
  {
    id: 'created-busy',
    title: 'Create two reports at once',
    call: 'Bugsee.createReport() twice without finishing the first',
    expect: 'The second call is refused with bugsee.createReport.unavailable; the first report is discarded afterwards.',
    run: async (api) => {
      const first = await api.createReport();
      try {
        const second = await api.createReport();
        await second.discard();
        return 'accepted (unexpected)';
      } catch (caught) {
        return (caught as { code?: string }).code ?? 'rejected';
      } finally {
        await first.discard();
      }
    },
  },
  {
    id: 'created-invalid',
    title: 'Create a report with a bad time to live',
    call: 'Bugsee.createReport({ timeToLiveMs: 10 })',
    expect: 'The call is refused with bugsee.createReport.invalid before anything reaches the SDK.',
    run: async (api) => {
      try {
        await api.createReport({ timeToLiveMs: 10 });
        return 'accepted (unexpected)';
      } catch (caught) {
        return (caught as { code?: string }).code ?? 'rejected';
      }
    },
  },
  {
    id: 'handler-redact',
    title: 'Set a report handler that edits the report, then upload',
    call: "Bugsee.setReportHandler({ onBeforeReportCreated: async (r) => { await r.setSummary('Edited by the handler'); await r.setAttribute('handled', true); } }) then Bugsee.upload('Original summary', 'Handler demo')",
    expect: 'The report on the dashboard is titled "Edited by the handler" (not "Original summary") and carries the attribute handled = true. The handler stays set until you remove it.',
    run: async (api) => {
      await api.setReportHandler({
        onBeforeReportCreated: async (report) => {
          await report.setSummary('Edited by the handler');
          await report.setAttribute('handled', true);
        },
      });
      await api.upload('Original summary', 'Handler demo');
      return done();
    },
  },
  {
    id: 'handler-throws',
    title: 'Set a report handler that throws, then upload',
    call: "Bugsee.setReportHandler({ onBeforeReportCreated: () => { throw new Error('redaction failed'); } }) then Bugsee.upload('Handler threw', 'Handler demo')",
    expect: 'The report is still uploaded, titled "Handler threw", but WITHOUT its video and without attachments (the handler might have been what redacts them). The handler stays set until you remove it.',
    run: async (api) => {
      await api.setReportHandler({
        onBeforeReportCreated: () => {
          throw new Error('redaction failed');
        },
      });
      await api.upload('Handler threw', 'Handler demo');
      return done();
    },
  },
  {
    id: 'handler-remove',
    title: 'Remove the report handler',
    call: 'Bugsee.setReportHandler(null)',
    expect: 'Later reports are uploaded as they are, with their video, and the handler is not called.',
    run: async (api) => (await api.setReportHandler(null), done()),
  },
  {
    id: 'handler-invalid',
    title: 'Set a report handler that has no callback',
    call: 'Bugsee.setReportHandler({})',
    expect: 'The call is refused with bugsee.setReportHandler.invalid before anything reaches the SDK; the handler that was set stays.',
    run: async (api) => {
      try {
        await api.setReportHandler({});
        return 'accepted (unexpected)';
      } catch (caught) {
        return (caught as { code?: string }).code ?? 'rejected';
      }
    },
  },
];
