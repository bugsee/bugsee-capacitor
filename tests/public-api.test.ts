// Pins the public API of `@bugsee/capacitor`. The root export is one
// explicit list in src/index.ts; adding or removing a name is a deliberate API change that must edit this list in the same PR.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as root from '../packages/plugin/src/index';
import * as testing from '../packages/plugin/src/testing';

const src = resolve(__dirname, '../packages/plugin/src');

/** Every name the module's `export { }` / `export type { }` clauses list (types are erased at runtime, so read the source). */
function declared(file: string, kind: 'value' | 'type'): string[] {
  const text = readFileSync(join(src, file), 'utf8').replace(/\/\/.*$/gm, '');
  expect(text, `${file} must list its exports explicitly (no export *)`).not.toMatch(/export\s+(type\s+)?\*/);
  expect(text.replace(/export\s+(type\s+)?\{[^}]*\}(\s*from\s*'[^']*')?;?/g, ''), `${file} may only contain export clauses and imports, no declarations`).not.toMatch(/\bexport\b/);
  const names: string[] = [];
  for (const m of text.matchAll(/export\s+(type\s+)?\{([^}]*)\}/g)) {
    for (const part of m[2]!.split(',')) {
      const inline = /^type\s+/.test(part.trim());
      const name = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop()!;
      if (name && (m[1] !== undefined || inline) === (kind === 'type')) names.push(name);
    }
  }
  return names.sort();
}

function expectSurface(what: string, actual: string[], expected: string[]): void {
  const added = actual.filter((n) => !expected.includes(n));
  const removed = expected.filter((n) => !actual.includes(n));
  const msg =
    `${what} changed.\n  added (not in the pinned list): ${added.join(', ') || '(none)'}\n  removed (pinned but missing): ${removed.join(', ') || '(none)'}\n` +
    'If this is intended, update the pinned list in tests/public-api.test.ts and follow docs/design.md "Public API surface".';
  expect(added.length + removed.length, msg).toBe(0);
}

const ROOT_VALUES = ['Bugsee', 'BugseeError', 'LIFECYCLE_EVENT_NAMES', 'LogLevel'];
const ROOT_TYPES = [
  'AndroidLaunchOptions',
  'ApmApi',
  'AppearanceApi',
  'BlackoutApi',
  'BreadcrumbEventData',
  'BreadcrumbFilter',
  'BreadcrumbInput',
  'BreadcrumbLevel',
  'BugseeApi',
  'CaptureApi',
  'CreateReportOptions',
  'CreatedReport',
  'DataApi',
  'DataAttachmentOptions',
  'DeleteOptions',
  'ErrorApi',
  'EventFilter',
  'EventParams',
  'ExceptionOptions',
  'FileAttachmentOptions',
  'FilterDecision',
  'HandlerReport',
  'IosLaunchOptions',
  'LaunchOptions',
  'LaunchOptionsApi',
  'LaunchOptionsSnapshot',
  'LifecycleApi',
  'LifecycleEventName',
  'LogEventData',
  'LogFilter',
  'LogLevelValue',
  'NetworkEventData',
  'NavigationCaptureOptions',
  'NetworkCaptureOptions',
  'NetworkFilter',
  'NotifyOptions',
  'ReportApi',
  'ReportColorName',
  'ReportColors',
  'ReportDialogOptions',
  'ReportHandler',
  'ReportHandlerApi',
  'ReportKind',
  'ReportSnapshot',
  'Scalar',
  'SecureApi',
  'SecureElement',
  'SecureHandle',
  'SecureRectangle',
  'SdkLifecycleEvent',
  'SdkLifecycleListener',
  'SdkStatus',
  'SharedLaunchOptions',
  'Span',
  'SpanStatus',
  'StatusChangeListener',
  'Subscription',
  'Transaction',
  'UploadOptions',
  'ViewHierarchyApi',
];
const TESTING_VALUES = ['createBugsee'];
const TESTING_TYPES = ['BugseeDeps', 'BugseeWrapperBridge', 'DiagnosticSink', 'SecureDom'];

describe('public API surface', () => {
  it('root runtime exports are exactly the pinned list', () => {
    expectSurface('The runtime exports of @bugsee/capacitor', Object.keys(root).sort(), ROOT_VALUES);
  });
  it('root type exports are exactly the pinned list', () => {
    expectSurface('The type exports of @bugsee/capacitor', declared('index.ts', 'type'), ROOT_TYPES);
  });
  it('index.ts value clause matches the runtime exports', () => {
    expect(declared('index.ts', 'value')).toEqual([...ROOT_VALUES].sort());
  });
  it('the testing subpath is exactly the pinned list', () => {
    expectSurface('The runtime exports of @bugsee/capacitor/testing', Object.keys(testing).sort(), TESTING_VALUES);
    expect(declared('testing.ts', 'value')).toEqual([...TESTING_VALUES].sort());
    expectSurface('The type exports of @bugsee/capacitor/testing', declared('testing.ts', 'type'), TESTING_TYPES);
  });
  it('internals are not reachable from the root', () => {
    for (const name of ['createRuntime', 'createBugsee', 'codeOf', 'WrapperChannel', 'JsFilters', 'nativeBridge', 'PLUGIN_NAME']) {
      expect(name in root, name).toBe(false);
    }
  });
  it('package.json exposes exactly the root and ./testing subpaths', () => {
    const pkg = JSON.parse(readFileSync(join(src, '../package.json'), 'utf8'));
    expect(Object.keys(pkg.exports).sort()).toEqual(['.', './testing']);
  });
  it('the facade instance carries the report methods', () => {
    const facade = testing.createBugsee({ platform: 'web' });
    expect(typeof facade.upload).toBe('function');
    expect(typeof facade.showReportDialog).toBe('function');
    expect(typeof facade.notify).toBe('function');
  });
  it('the facade instance carries setReportHandler', () => {
    const facade = testing.createBugsee({ platform: 'web' });
    expect(typeof facade.setReportHandler).toBe('function');
  });
  it('the facade instance carries the secure-region methods', () => {
    const facade = testing.createBugsee({ platform: 'web' });
    expect(typeof facade.secure).toBe('function');
    expect(typeof facade.setSecureRectangles).toBe('function');
  });
  it('the facade instance carries startTransaction', () => {
    const facade = testing.createBugsee({ platform: 'web' });
    expect(typeof facade.startTransaction).toBe('function');
  });
  it('the facade instance carries the appearance methods', () => {
    const facade = testing.createBugsee({ platform: 'web' });
    expect(typeof facade.setAppearance).toBe('function');
    expect(typeof facade.getAppearance).toBe('function');
  });
  it('the facade instance carries setConsoleCapture', () => {
    const facade = testing.createBugsee({ platform: 'web' });
    expect(typeof facade.setConsoleCapture).toBe('function');
  });
  it('the facade instance carries setNavigationCapture', () => {
    const facade = testing.createBugsee({ platform: 'web' });
    expect(typeof facade.setNavigationCapture).toBe('function');
  });
  it('the facade instance carries setNetworkCapture', () => {
    const facade = testing.createBugsee({ platform: 'web' });
    expect(typeof facade.setNetworkCapture).toBe('function');
  });
  it('the facade instance carries setGlobalErrorsAsCrash', () => {
    const facade = testing.createBugsee({ platform: 'web' });
    expect(typeof facade.setGlobalErrorsAsCrash).toBe('function');
  });
  it('the facade instance carries the launch-option methods', () => {
    const facade = testing.createBugsee({ platform: 'web' });
    for (const name of ['relaunch', 'getLaunchOptions', 'getHostLaunchOptions'] as const) expect(typeof facade[name], name).toBe('function');
  });

  it('the facade instance carries captureViewHierarchy', () => {
    expect(typeof testing.createBugsee({ platform: 'web' }).captureViewHierarchy).toBe('function');
  });
});
