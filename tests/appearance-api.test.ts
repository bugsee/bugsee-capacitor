// Report dialog colors (contract A49): setAppearance and getAppearance on the facade.
import { describe, expect, it } from 'vitest';
import { createBugsee } from '../packages/plugin/src/bugsee';
import { normalizeColor, REPORT_COLOR_NAMES } from '../packages/plugin/src/appearance';
import { MockBridge } from '../packages/plugin/test/core/mock-bridge';

function setup(platform = 'android') {
  const mock = new MockBridge();
  const lines: string[] = [];
  const bugsee = createBugsee({
    bridge: mock.bridge,
    platform,
    sink: (l) => lines.push(l),
    window: { devicePixelRatio: 1, visualViewport: { scale: 1 } },
    ready: () => Promise.resolve(),
    eventTarget: { addEventListener() {}, removeEventListener() {} },
  });
  return { mock, bugsee, lines };
}
const sent = (mock: MockBridge, n = 0): Record<string, string> =>
  JSON.parse((mock.named('setAppearance')[n]!.args as { json: string }).json) as Record<string, string>;

describe('normalizeColor', () => {
  it.each([
    ['#fff', '#ffffffff'],
    ['fff', '#ffffffff'],
    ['#F80A', '#ff8800aa'],
    ['#112233', '#112233ff'],
    ['#112233CC', '#112233cc'],
    ['abcdef12', '#abcdef12'],
  ])('%s becomes %s', (input, wire) => expect(normalizeColor(input)).toBe(wire));
  it.each(['', '#', '#12', '#12345', '#1234567', '#123456789', '#ggg', ' #fff', '#fff ', 'red', 'rgb(1,2,3)', '#12 345', 12, null, undefined, {}])(
    '%j is not a color',
    (input) => expect(normalizeColor(input)).toBeUndefined(),
  );
});

describe('setAppearance', () => {
  it('sends every color once, normalised, in one call and needs no launch', async () => {
    const { mock, bugsee } = setup();
    await bugsee.setAppearance({ backgroundColor: '#FFF', textColor: '#102030', hintColor: '11223344' });
    expect(mock.named('setAppearance')).toHaveLength(1);
    expect(sent(mock)).toEqual({ backgroundColor: '#ffffffff', textColor: '#102030ff', hintColor: '#11223344' });
    expect(mock.named('launch')).toHaveLength(0);
  });

  it('accepts every documented name', async () => {
    const { mock, bugsee } = setup();
    const all = Object.fromEntries(REPORT_COLOR_NAMES.map((n) => [n, '#010203']));
    await bugsee.setAppearance(all);
    expect(Object.keys(sent(mock)).sort()).toEqual([...REPORT_COLOR_NAMES].sort());
  });

  it('an empty object resolves and does not call native', async () => {
    const { mock, bugsee } = setup();
    await bugsee.setAppearance({});
    expect(mock.named('setAppearance')).toHaveLength(0);
  });

  const bad: Array<[string, unknown]> = [
    ['an unknown name', { nope: '#fff' }],
    ['a prototype name', JSON.parse('{"__proto__x":"#fff"}')],
    ['a bad color next to a good one', { textColor: '#fff', backgroundColor: 'red' }],
    ['an undefined color', { textColor: undefined }],
    ['a number color', { textColor: 0xffffff }],
    ['null', null],
    ['an array', ['#fff']],
    ['a string', '#fff'],
    ['undefined', undefined],
  ];
  it.each(bad)('rejects %s as invalid, sends nothing and sets nothing', async (_label, input) => {
    const { mock, bugsee, lines } = setup();
    await expect(bugsee.setAppearance(input as never)).rejects.toMatchObject({ code: 'bugsee.setAppearance.invalid' });
    expect(mock.named('setAppearance')).toHaveLength(0);
    expect(lines).toEqual([]);
  });

  it('a throwing getter or proxy becomes the code, not the thrown error', async () => {
    const { bugsee } = setup();
    const getter = {
      get textColor(): string {
        throw new Error('secret text');
      },
    };
    await expect(bugsee.setAppearance(getter)).rejects.toMatchObject({ code: 'bugsee.setAppearance.invalid' });
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    await expect(bugsee.setAppearance(revoked.proxy)).rejects.toMatchObject({ code: 'bugsee.setAppearance.invalid' });
  });

  it('reports a native skip once as a diagnostic naming only known names', async () => {
    const { mock, bugsee, lines } = setup('ios');
    mock.setAppearanceAnswer = JSON.stringify(['actionBarTextColor', 'secret text']);
    await bugsee.setAppearance({ actionBarTextColor: '#fff', textColor: '#000' });
    expect(lines).toEqual(['bugsee: setAppearance skipped on ios: actionBarTextColor']);
  });

  it('says nothing when native skipped nothing, and ignores an unreadable skip list', async () => {
    const { mock, bugsee, lines } = setup();
    await bugsee.setAppearance({ textColor: '#000' });
    mock.setAppearanceAnswer = 'not json';
    await bugsee.setAppearance({ textColor: '#000' });
    mock.setAppearanceAnswer = '{"a":1}';
    await bugsee.setAppearance({ textColor: '#000' });
    expect(lines).toEqual([]);
  });

  it('passes a native code through and names nothing else', async () => {
    const { mock, bugsee, lines } = setup();
    mock.rejects['setAppearance'] = { code: 'bugsee.setAppearance.invalid', message: 'secret text' };
    await expect(bugsee.setAppearance({ textColor: '#000' })).rejects.toMatchObject({ code: 'bugsee.setAppearance.invalid' });
    mock.rejects['setAppearance'] = new Error('secret text');
    await expect(bugsee.setAppearance({ textColor: '#000' })).rejects.toMatchObject({ code: 'bugsee.setAppearance.failed' });
    expect(lines).toEqual(['bugsee: setAppearance bugsee.setAppearance.invalid', 'bugsee: setAppearance bugsee.setAppearance.failed']);
    expect(lines.join()).not.toContain('secret');
  });

  it('on web it validates, then does nothing, with one diagnostic', async () => {
    const { mock, bugsee, lines } = setup('web');
    await expect(bugsee.setAppearance({ textColor: 'red' })).rejects.toMatchObject({ code: 'bugsee.setAppearance.invalid' });
    await bugsee.setAppearance({ textColor: '#000' });
    await bugsee.setAppearance({ textColor: '#111' });
    expect(await bugsee.getAppearance()).toEqual({});
    expect(mock.calls).toEqual([]);
    expect(lines).toEqual(['bugsee: appearance unsupported on web']);
  });
});

describe('getAppearance', () => {
  it('returns the colors native holds', async () => {
    const { mock, bugsee } = setup();
    mock.appearanceJson = JSON.stringify({ backgroundColor: '#112233ff', textColor: '#00000080' });
    expect(await bugsee.getAppearance()).toEqual({ backgroundColor: '#112233ff', textColor: '#00000080' });
    expect(mock.named('getAppearance')[0]!.args).toEqual({});
  });

  it('leaves out unknown names and unreadable colors', async () => {
    const { mock, bugsee } = setup();
    mock.appearanceJson = JSON.stringify({ textColor: '#112233ff', nope: '#112233ff', hintColor: 'red', versionColor: '#fff', actionBarColor: 5 });
    expect(await bugsee.getAppearance()).toEqual({ textColor: '#112233ff' });
  });

  it.each(['not json', '[]', 'null', '"x"', '5'])('rejects a native answer of %s as failed', async (text) => {
    const { mock, bugsee, lines } = setup();
    mock.appearanceJson = text;
    await expect(bugsee.getAppearance()).rejects.toMatchObject({ code: 'bugsee.getAppearance.failed' });
    expect(lines).toEqual(['bugsee: getAppearance bugsee.getAppearance.failed']);
  });

  it('rejects a missing answer as failed', async () => {
    const { mock, bugsee } = setup();
    (mock as unknown as { appearanceJson: unknown }).appearanceJson = undefined;
    await expect(bugsee.getAppearance()).rejects.toMatchObject({ code: 'bugsee.getAppearance.failed' });
  });

  it('passes a native code through', async () => {
    const { mock, bugsee } = setup();
    mock.rejects['getAppearance'] = new Error('secret text');
    await expect(bugsee.getAppearance()).rejects.toMatchObject({ code: 'bugsee.getAppearance.failed' });
  });
});
