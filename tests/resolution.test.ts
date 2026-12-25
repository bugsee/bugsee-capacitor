// Tests that import the package by name ('@bugsee/capacitor', as an app would) must run against the workspace source, not a
// build output: vitest.config.ts aliases the name to packages/plugin/src/index.ts, so the suite needs no prior `tsc -b`.
import { describe, expect, it } from 'vitest';
import * as byName from '@bugsee/capacitor';
import * as bySource from '../packages/plugin/src/index';

describe('package-name resolution in tests', () => {
  it("'@bugsee/capacitor' is the workspace source module, not dist/", () => {
    expect(byName.Bugsee).toBe(bySource.Bugsee);
  });
});

describe('testing subpath resolution', () => {
  it("'@bugsee/capacitor/testing' is the workspace testing module", async () => {
    const byName = await import('@bugsee/capacitor/testing');
    const bySource = await import('../packages/plugin/src/testing');
    expect(byName.createBugsee).toBe(bySource.createBugsee);
  });
});
