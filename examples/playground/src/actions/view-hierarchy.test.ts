import { describe, expect, it } from 'vitest';
import { viewHierarchyActions } from './view-hierarchy';
import { checkCatalogue } from './types';
import type { ViewHierarchyApi } from '@bugsee/capacitor';

describe('view hierarchy actions', () => {
  it('are a well-formed catalogue and the call text names the call the action makes', async () => {
    expect(checkCatalogue(viewHierarchyActions)).toEqual([]);
    let calls = 0;
    const api: ViewHierarchyApi = { captureViewHierarchy: () => (calls++, Promise.resolve()) };
    for (const action of viewHierarchyActions) {
      expect(await action.run(api), action.id).toBe('done');
      expect(action.call, action.id).toBe('Bugsee.captureViewHierarchy()');
    }
    expect(calls).toBe(viewHierarchyActions.length);
  });
});
