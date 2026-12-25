// The build-token check (contract A48): the fingerprint the build recorded against the token launch() is given.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBugsee } from '../packages/plugin/src/bugsee';
import { buildTokenVerdict, checkBuildToken, tokenFingerprint } from '../packages/plugin/src/build-token';
import { createUnavailableBridge } from '../packages/plugin/src/core/index';
import { sha256Hex } from '../packages/plugin/src/sha256';
import { MockBridge, flushMicrotasks } from '../packages/plugin/test/core/mock-bridge';

const TOKEN = 'BGSAPT:11111111-2222-3333-4444-555555555555';
const OTHER = 'BGSAPT:99999999-8888-7777-6666-555555555555';
const K = 'com.bugsee.option.';
const MASK = `${K}capture.crash-signals`;
const reference = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const MISMATCH_LINE = 'bugsee: launch.token differs from the build token (native symbols and build records go to another app)';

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

describe('sha256Hex', () => {
  it('matches the platform implementation on empty, short, block-edge, multi-block and non-ASCII text', () => {
    const samples = ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(63), 'a'.repeat(64), 'a'.repeat(65), 'a'.repeat(1000), TOKEN, 'h\u00e9llo \u20ac \ud83d\ude00', '\ud800x'];
    for (const text of samples) expect(sha256Hex(text), JSON.stringify(text.slice(0, 12))).toBe(reference(text));
  });
  it('gives the published vector for abc', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('tokenFingerprint', () => {
  it('is the first 16 hex characters of the SHA-256 of the trimmed token, and never contains the token', () => {
    const fp = tokenFingerprint(TOKEN);
    expect(fp).toBe(reference(TOKEN).slice(0, 16));
    // The same value the Android TestKit test (android/harness/token-fingerprint) expects of the Gradle script for this token.
    expect(fp).toBe('4272d53bbf664c49');
    expect(fp).toMatch(/^[0-9a-f]{16}$/);
    expect(TOKEN).not.toContain(fp!);
    expect(tokenFingerprint(`  ${TOKEN}\r\n`)).toBe(fp);
  });
  it('is null for a blank token', () => {
    for (const blank of ['', '   ', '\n\t ']) expect(tokenFingerprint(blank)).toBeNull();
  });
  it('differs for another token', () => {
    expect(tokenFingerprint(OTHER)).not.toBe(tokenFingerprint(TOKEN));
  });
});

describe('buildTokenVerdict', () => {
  const fp = tokenFingerprint(TOKEN)!;
  it('match, mismatch', () => {
    expect(buildTokenVerdict(fp, TOKEN)).toBe('match');
    expect(buildTokenVerdict(fp.toUpperCase(), ` ${TOKEN}\n`)).toBe('match');
    expect(buildTokenVerdict(fp, OTHER)).toBe('mismatch');
  });
  it('nothing recorded, or something that is not a fingerprint, is not applicable', () => {
    for (const recorded of ['', '  ', undefined, null, 7, {}, 'abc', fp.slice(1), `${fp}0`, `${fp.slice(0, 15)}g`, TOKEN]) {
      expect(buildTokenVerdict(recorded, TOKEN), JSON.stringify(recorded)).toBe('notApplicable');
    }
  });
  it('a blank launch token is not applicable', () => {
    expect(buildTokenVerdict(fp, '  ')).toBe('notApplicable');
  });
});

describe('checkBuildToken', () => {
  it('asks native once with an empty object and says nothing on a match', async () => {
    const mock = new MockBridge();
    mock.buildTokenFingerprint = tokenFingerprint(TOKEN)!;
    const lines: string[] = [];
    expect(await checkBuildToken({ bridge: () => mock.bridge, sink: (l) => lines.push(l) }, TOKEN)).toBe('match');
    expect(mock.named('getBuildTokenFingerprint').map((c) => c.args)).toEqual([{}]);
    expect(lines).toEqual([]);
  });
  it('says one line on a mismatch, with no token and no fingerprint in it', async () => {
    const mock = new MockBridge();
    mock.buildTokenFingerprint = tokenFingerprint(OTHER)!;
    const lines: string[] = [];
    expect(await checkBuildToken({ bridge: () => mock.bridge, sink: (l) => lines.push(l) }, TOKEN)).toBe('mismatch');
    expect(lines).toEqual([MISMATCH_LINE]);
    const text = lines.join('\n');
    for (const secret of [TOKEN, OTHER, tokenFingerprint(TOKEN)!, tokenFingerprint(OTHER)!, '11111111']) expect(text).not.toContain(secret);
  });
  it('is silent and never throws when nothing was recorded or native rejects or throws, and survives a throwing sink', async () => {
    const lines: string[] = [];
    const sink = (l: string): void => void lines.push(l);
    const none = new MockBridge();
    expect(await checkBuildToken({ bridge: () => none.bridge, sink }, TOKEN)).toBe('notApplicable');
    const rejecting = new MockBridge();
    rejecting.rejects['getBuildTokenFingerprint'] = { code: 'bugsee.getBuildTokenFingerprint.failed' };
    expect(await checkBuildToken({ bridge: () => rejecting.bridge, sink }, TOKEN)).toBe('notApplicable');
    const throwing = new MockBridge();
    throwing.throws['getBuildTokenFingerprint'] = new Error('native text');
    expect(await checkBuildToken({ bridge: () => throwing.bridge, sink }, TOKEN)).toBe('notApplicable');
    expect(await checkBuildToken({ bridge: () => createUnavailableBridge(), sink }, TOKEN)).toBe('notApplicable');
    expect(await checkBuildToken({ bridge: () => ({}) as never, sink }, TOKEN)).toBe('notApplicable');
    const mismatching = new MockBridge();
    mismatching.buildTokenFingerprint = tokenFingerprint(OTHER)!;
    expect(
      await checkBuildToken(
        {
          bridge: () => mismatching.bridge,
          sink: () => {
            throw new Error('broken sink');
          },
        },
        TOKEN,
      ),
    ).toBe('mismatch'); // the verdict stands; only the line is lost
    expect(lines).toEqual([]);
  });
});

describe('launch() runs the check after a successful launch', () => {
  it('warns once when the recorded fingerprint is of another token, on both platforms, and the launch still resolves', async () => {
    for (const platform of ['android', 'ios']) {
      const { mock, bugsee, lines } = setup(platform);
      mock.buildTokenFingerprint = tokenFingerprint(OTHER)!;
      await expect(bugsee.launch(TOKEN, { [MASK]: 128 })).resolves.toBeUndefined();
      await flushMicrotasks();
      expect(lines.filter((l) => l === MISMATCH_LINE), platform).toHaveLength(1);
      expect(mock.named('getBuildTokenFingerprint'), platform).toHaveLength(1);
      expect(lines.join('\n')).not.toContain(TOKEN);
    }
  });
  it('is silent on a match and when the build recorded nothing', async () => {
    const matching = setup();
    matching.mock.buildTokenFingerprint = tokenFingerprint(TOKEN)!;
    await matching.bugsee.launch(TOKEN, { [MASK]: 128 });
    await flushMicrotasks();
    expect(matching.lines).toEqual([]);
    expect(matching.mock.named('getBuildTokenFingerprint')).toHaveLength(1);
    const missing = setup();
    await missing.bugsee.launch(TOKEN, { [MASK]: 128 });
    await flushMicrotasks();
    expect(missing.lines).toEqual([]);
  });
  it('does not call native for the fingerprint when the launch fails or on a platform without a native SDK', async () => {
    const failing = setup();
    failing.mock.rejects['launch'] = { code: 'bugsee.launch.failed' };
    await expect(failing.bugsee.launch(TOKEN, { [MASK]: 128 })).rejects.toMatchObject({ code: 'bugsee.launch.failed' });
    await flushMicrotasks();
    expect(failing.mock.named('getBuildTokenFingerprint')).toHaveLength(0);
    const web = setup('web');
    web.mock.buildTokenFingerprint = tokenFingerprint(OTHER)!;
    await web.bugsee.launch(TOKEN, { [MASK]: 128 });
    await flushMicrotasks();
    expect(web.mock.named('getBuildTokenFingerprint')).toHaveLength(0);
  });
  it('a failing fingerprint read neither fails the launch nor logs', async () => {
    const { mock, bugsee, lines } = setup();
    mock.rejects['getBuildTokenFingerprint'] = { code: 'bugsee.getBuildTokenFingerprint.failed' };
    await expect(bugsee.launch(TOKEN, { [MASK]: 128 })).resolves.toBeUndefined();
    await flushMicrotasks();
    expect(lines).toEqual([]);
  });
  it('a relaunch checks again, with the replayed token', async () => {
    const { mock, bugsee, lines } = setup();
    mock.buildTokenFingerprint = tokenFingerprint(TOKEN)!;
    await bugsee.launch(TOKEN, { [MASK]: 128 });
    await bugsee.relaunch();
    await flushMicrotasks();
    expect(mock.named('getBuildTokenFingerprint')).toHaveLength(2);
    expect(lines).toEqual([]);
    mock.buildTokenFingerprint = tokenFingerprint(OTHER)!;
    await bugsee.relaunch();
    await flushMicrotasks();
    expect(lines).toEqual([MISMATCH_LINE]);
  });
});

describe('the three copies of the record agree', () => {
  const plugin = resolve(__dirname, '../packages/plugin');
  const read = (p: string): string => readFileSync(join(plugin, p), 'utf8');
  it('the asset name: Gradle script and Java reader', () => {
    const java = /ASSET_NAME\s*=\s*"([^"]+)"/.exec(read('android/src/main/java/com/bugsee/capacitor/BuildTokenFingerprint.java'))?.[1];
    expect(java).toBe('bugsee_build_token_fingerprint.txt');
    expect(read('android/build.gradle')).toContain(`'${java}'`);
  });
  it('the Info.plist key: shell helper and Swift reader', () => {
    const swift = /infoKey = "([^"]+)"/.exec(read('ios/Sources/BugseePlugin/BuildTokenFingerprint.swift'))?.[1];
    expect(swift).toBe('BugseeBuildTokenFingerprint');
    expect(read('scripts/bugsee-upload-dsyms.sh')).toContain(`:${swift} `);
  });
  it('the Gradle script writes a 16 character digest prefix and never the token', () => {
    const gradle = read('android/build.gradle');
    expect(gradle).toContain("MessageDigest.getInstance('SHA-256')");
    expect(gradle).toContain('(0..<8).collect');
    // Nothing is recorded unless the Bugsee Gradle plugin (the thing that uploads) is applied.
    expect(gradle).toContain("hasPlugin('com.bugsee.android.gradle')");
    expect(gradle).toContain("file.text = fingerprint.get() + '\\n'");
    expect(gradle).not.toMatch(/file\.text\s*=\s*(token|from)/);
  });
});
