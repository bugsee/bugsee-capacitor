import type { ReportApi } from 'bugsee-capacitor';
import type { Action } from './types';

const done = (): string => 'done';

export const reportActions: ReadonlyArray<Action<ReportApi>> = [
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
    expect: 'A report appears with its logs and events but no video; the report says the video was left out by the app.',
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
];
