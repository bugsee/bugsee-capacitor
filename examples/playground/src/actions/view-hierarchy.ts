import type { ViewHierarchyApi } from '@bugsee/capacitor';
import type { Action } from './types';

export const viewHierarchyActions: ReadonlyArray<Action<ViewHierarchyApi>> = [
  {
    id: 'capture-view-hierarchy',
    title: 'Capture the view hierarchy now',
    call: 'Bugsee.captureViewHierarchy()',
    expect:
      'The next report carries a view hierarchy of this page: element tags, a few identifiers and boxes, no text. If the sample box on the Privacy tab was secured first ' +
      '(Secure the sample box (API) on the Privacy tab), it shows as one opaque BugseeSecureView node with nothing below it.',
    run: async (api) => (await api.captureViewHierarchy(), 'done'),
  },
];
