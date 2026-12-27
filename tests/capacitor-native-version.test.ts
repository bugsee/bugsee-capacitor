// The Capacitor runtime version (wrapper context key `capacitor-native`, contract A12): the copies of its names agree across JS, Android, iOS
// and the Gradle script.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTEXT_CAPACITOR_CORE, CONTEXT_CAPACITOR_NATIVE } from '../packages/plugin/src/capacitor-version';

const root = resolve(__dirname, '..');
const plugin = join(root, 'packages/plugin');
const read = (p: string): string => readFileSync(join(plugin, p), 'utf8');
const one = (text: string, re: RegExp, what: string): string => {
  const m = re.exec(text);
  if (!m || m[1] === undefined) throw new Error(`copy not found: ${what}`);
  return m[1];
};
const javaDir = 'android/src/main/java/com/bugsee/capacitor';
const swiftDir = 'ios/Sources/BugseePlugin';

describe('the context key and the record names agree everywhere', () => {
  it('capacitor-native: TS, Android and iOS', () => {
    expect(CONTEXT_CAPACITOR_NATIVE).toBe('capacitor-native');
    expect(one(read(`${javaDir}/WrapperIdentity.java`), /CONTEXT_CAPACITOR_NATIVE\s*=\s*"([^"]+)"/, 'android key')).toBe(CONTEXT_CAPACITOR_NATIVE);
    expect(one(read(`${swiftDir}/CapacitorNativeVersion.swift`), /contextKey\s*=\s*"([^"]+)"/, 'ios key')).toBe(CONTEXT_CAPACITOR_NATIVE);
  });
  it('capacitor-core is a JS-only key: native has no copy of it', () => {
    expect(CONTEXT_CAPACITOR_CORE).toBe('capacitor-core');
    for (const file of [`${javaDir}/WrapperIdentity.java`, `${javaDir}/CapacitorNativeVersion.java`, `${swiftDir}/CapacitorNativeVersion.swift`]) {
      expect(read(file)).not.toContain(CONTEXT_CAPACITOR_CORE);
    }
  });
  it('the Android asset name is the one the Gradle script writes', () => {
    const java = one(read(`${javaDir}/CapacitorNativeVersion.java`), /ASSET_NAME\s*=\s*"([^"]+)"/, 'android asset');
    expect(java).toBe('bugsee_capacitor_native_version.txt');
    expect(read('android/build.gradle')).toContain(`new File(dir, '${java}')`);
  });
  it('the version shape and cap are the same in the Gradle script, Java, Swift and TS', () => {
    const shape = '[0-9]+\\.[0-9]+\\.[0-9]+(?:[-+][0-9A-Za-z.+-]+)?';
    expect(read('android/build.gradle').replace(/\\\\/g, '\\')).toContain(shape);
    expect(read(`${javaDir}/CapacitorNativeVersion.java`).replace(/\\\\/g, '\\')).toContain(shape);
    expect(read('src/capacitor-version.ts')).toContain('/^\\d+\\.\\d+\\.\\d+(?:[-+][0-9A-Za-z.+-]+)?$/');
    for (const text of [read('android/build.gradle'), read(`${javaDir}/CapacitorNativeVersion.java`)]) expect(text).toMatch(/length\(\) <= (64|MAX_LENGTH)/);
    expect(read(`${javaDir}/CapacitorNativeVersion.java`)).toContain('MAX_LENGTH = 64');
    expect(read('android/build.gradle')).toContain('length() <= 64');
    expect(read(`${swiftDir}/CapacitorNativeVersion.swift`)).toContain('maxLength = 64');
  });
});

describe('the production wiring is in place', () => {
  it('the plugin load offers the facts when the early provider has not set them', () => {
    expect(read(`${javaDir}/BugseeWrapperBridge.java`)).toContain('registry.setNativeFactsIfAbsent(CapacitorNativeVersion.facts(getContext()))');
  });
  it('the early provider registers through the helper that sets the facts first', () => {
    const provider = read(`${javaDir}/WrapperEarlyRegistrationProvider.java`);
    expect(provider).toMatch(/try \{\s*registerEarly\(WrapperRuntime\.get\(\), getContext\(\)\);\s*\} catch \(final Throwable t\)/);
    expect(provider.indexOf('setNativeFacts(CapacitorNativeVersion.facts(context))')).toBeLessThan(provider.indexOf('register(WrapperIdentity.initial())'));
  });
  it('the iOS production state passes the facts of Capacitor\'s own bundle', () => {
    expect(read(`${swiftDir}/BugseeWrapperBridge.swift`)).toContain('nativeFacts: CapacitorNativeVersion.fromCapacitorBundle(Bundle(for: CAPPlugin.self))');
  });
});
