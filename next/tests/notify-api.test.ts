// Notifications to messaging integrations (contract A38): validation before the bridge, null handling, the not-launched and web no-ops, codes only.
import { describe, expect, it } from 'vitest';
import { createBugsee } from '../packages/plugin/src/bugsee';
import { MockBridge, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';

const TOKEN = '00000000-0000-4000-8000-000000000000';

async function launched(platform = 'android', sink?: (line: string) => void) {
  const mock = new MockBridge();
  const bugsee = createBugsee({
    bridge: mock.bridge,
    platform,
    ...(sink ? { sink } : {}),
    window: { devicePixelRatio: 1, visualViewport: { scale: 1 } },
    ready: () => Promise.resolve(),
    eventTarget: { addEventListener() {}, removeEventListener() {} },
  });
  await bugsee.launch(TOKEN);
  mock.emitLifecycle({ name: 'Launching', data: null });
  mock.emitLifecycle({ name: 'Launched', data: null });
  await flushMicrotasks();
  return { mock, bugsee };
}

describe('Bugsee.notify', () => {
  it('sends only the title by default', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.notify('Deploy done');
    expect(mock.named('notify').map((c) => c.args)).toEqual([{ title: 'Deploy done', body: null, severity: null, fieldsJson: null, urgent: false }]);
  });
  it('sends the body, severity, fields as JSON text in key order and urgent', async () => {
    const { mock, bugsee } = await launched('ios');
    await bugsee.notify('t', { body: 'b', severity: 4, fields: { zed: '1', alpha: 'two' }, urgent: true });
    expect(mock.named('notify')[0]!.args).toEqual({ title: 't', body: 'b', severity: 4, fieldsJson: '{"zed":"1","alpha":"two"}', urgent: true });
  });
  it('treats null body, severity and fields like omitted ones (the other wrappers accept null for body and fields)', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.notify('t', { body: null, severity: null, fields: null });
    expect(mock.named('notify')[0]!.args).toEqual({ title: 't', body: null, severity: null, fieldsJson: null, urgent: false });
  });
  it('accepts an empty body, an empty field value, an empty fields object and both ends of the severity range', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.notify('t', { body: '', fields: { k: '' }, severity: 1 });
    await bugsee.notify('t', { fields: {}, severity: 5 });
    const sent = mock.named('notify').map((c) => c.args as { body: string | null; fieldsJson: string | null; severity: number });
    expect(sent.map((a) => a.severity)).toEqual([1, 5]);
    expect(sent[0]).toMatchObject({ body: '', fieldsJson: '{"k":""}' });
    expect(sent[1]!.fieldsJson).toBe('{}');
  });
  it('replaces lone surrogates in the title, body and fields', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.notify('a\ud800b', { body: 'c\udc00d', fields: { 'k\ud800': 'v\udc00' } });
    expect(mock.named('notify')[0]!.args).toMatchObject({ title: 'a\ufffdb', body: 'c\ufffdd', fieldsJson: '{"k\ufffd":"v\ufffd"}' });
  });
  it('keeps the title untrimmed (only a blank one is refused)', async () => {
    const { mock, bugsee } = await launched();
    await bugsee.notify('  hi  ');
    expect(mock.named('notify')[0]!.args).toMatchObject({ title: '  hi  ' });
  });
  it('sends a field named __proto__ as an ordinary field', async () => {
    const { mock, bugsee } = await launched();
    const fields = JSON.parse('{"__proto__":"x","a":"b"}') as Record<string, string>;
    await bugsee.notify('t', { fields });
    expect(mock.named('notify')[0]!.args).toMatchObject({ fieldsJson: '{"__proto__":"x","a":"b"}' });
  });
  it.each([
    ['a missing title', () => [undefined as never]],
    ['a null title', () => [null as never]],
    ['a number title', () => [5 as never]],
    ['an empty title', () => ['']],
    ['a blank title', () => [' \t\n']],
    ['options that are null', () => ['t', null as never]],
    ['options that are a string', () => ['t', 'x' as never]],
    ['options that are an array', () => ['t', [] as never]],
    ['a number body', () => ['t', { body: 3 as never }]],
    ['severity 0', () => ['t', { severity: 0 }]],
    ['severity 6', () => ['t', { severity: 6 }]],
    ['a fractional severity', () => ['t', { severity: 2.5 }]],
    ['a string severity', () => ['t', { severity: '2' as never }]],
    ['a boolean severity', () => ['t', { severity: true as never }]],
    ['fields that are an array', () => ['t', { fields: [] as never }]],
    ['fields that are a string', () => ['t', { fields: 'x' as never }]],
    ['a number field value', () => ['t', { fields: { a: 1 as never } }]],
    ['a null field value', () => ['t', { fields: { a: null as never } }]],
    ['an empty field name', () => ['t', { fields: { '': 'x' } }]],
    ['a field name over 1024 units', () => ['t', { fields: { ['k'.repeat(1025)]: 'x' } }]],
    ['a field value over 1024 units', () => ['t', { fields: { k: 'v'.repeat(1025) } }]],
    ['more than 100 fields', () => ['t', { fields: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`k${i}`, 'v'])) }]],
    ['two field names that collide after sanitising', () => ['t', { fields: { 'a\ud800': 'x', 'a\udc00': 'y' } }]],
    ['a string urgent', () => ['t', { urgent: 'yes' as never }]],
    ['a numeric urgent', () => ['t', { urgent: 1 as never }]],
    ['a null urgent', () => ['t', { urgent: null as never }]],
  ])('rejects %s with bugsee.notify.invalid and calls nothing', async (_name, args) => {
    const { mock, bugsee } = await launched();
    await expect((bugsee.notify as (...a: unknown[]) => Promise<void>)(...args())).rejects.toMatchObject({ code: 'bugsee.notify.invalid' });
    expect(mock.named('notify')).toHaveLength(0);
  });
  it('rejects a throwing getter, a throwing Proxy and a throwing field getter with the code only', async () => {
    const { mock, bugsee } = await launched();
    const secret = 'secret-text-do-not-leak';
    const getter = { get body(): string { throw new Error(secret); } };
    const fieldGetter = { fields: { get k(): string { throw new Error(secret); } } };
    const proxy = new Proxy({}, { ownKeys() { throw new Error(secret); } });
    for (const options of [getter, fieldGetter, { fields: proxy }]) {
      const err = await bugsee.notify('t', options as never).then(() => null, (e: unknown) => e as Error);
      expect(err).toMatchObject({ code: 'bugsee.notify.invalid' });
      expect(JSON.stringify([err!.message, (err as { code: string }).code])).not.toContain(secret);
    }
    expect(mock.named('notify')).toHaveLength(0);
  });
  it('names the field in the diagnostic, never the value', async () => {
    const lines: string[] = [];
    const { bugsee } = await launched('android', (l) => lines.push(l));
    await expect(bugsee.notify('t', { fields: { k: 5 as never } })).rejects.toBeTruthy();
    await expect(bugsee.notify('  ')).rejects.toBeTruthy();
    expect(lines).toEqual(['bugsee: notify invalid fields', 'bugsee: notify invalid title']);
  });
  it('passes a native reject on as its code only', async () => {
    const { mock, bugsee } = await launched();
    mock.rejects['notify'] = Object.assign(new Error('text'), { code: 'bugsee.notify.failed' });
    await expect(bugsee.notify('t')).rejects.toMatchObject({ code: 'bugsee.notify.failed' });
  });
  it('before launch it resolves without calling native (one diagnostic); on web too', async () => {
    const lines: string[] = [];
    const mock = new MockBridge();
    const early = createBugsee({ bridge: mock.bridge, platform: 'ios', sink: (l) => lines.push(l) });
    await early.notify('t');
    const web = createBugsee({ bridge: mock.bridge, platform: 'web', sink: (l) => lines.push(l) });
    await web.notify('t');
    expect(mock.calls).toHaveLength(0);
    expect(lines).toEqual(['bugsee: notify skipped: not launched', 'bugsee: notify unsupported on this platform']);
  });
  it('validates before the not-launched skip', async () => {
    const mock = new MockBridge();
    const early = createBugsee({ bridge: mock.bridge, platform: 'ios' });
    await expect(early.notify('')).rejects.toMatchObject({ code: 'bugsee.notify.invalid' });
  });
  it('after a successful stop it is skipped, and a relaunch re-enables it', async () => {
    const lines: string[] = [];
    const { mock, bugsee } = await launched('android', (l) => lines.push(l));
    await bugsee.stop();
    await bugsee.notify('t');
    expect(mock.named('notify')).toHaveLength(0);
    expect(lines).toContain('bugsee: notify skipped: not launched');
    await bugsee.launch(TOKEN);
    mock.emitLifecycle({ name: 'Launching', data: null });
    mock.emitLifecycle({ name: 'Launched', data: null });
    await flushMicrotasks();
    await bugsee.notify('t');
    expect(mock.named('notify')).toHaveLength(1);
  });
});
