import { describe, expect, it } from 'vitest';
import { checkMergedManifest, checkSdkConvergence } from './check-android-integration.mjs';

const MANIFEST = `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <application>
    <!-- <provider android:name="com.bugsee.capacitor.WrapperEarlyRegistrationProvider" android:initOrder="1"/> -->
    <meta-data android:name="com.bugsee.wrapper-hold" android:value="true"/>
    <meta-data android:name="com.bugsee.android.BUILD_UUID" android:value="00000000-0000-0000-0000-000000000000"/>
    <provider android:authorities="x.w" android:directBootAware="true" android:exported="false" android:initOrder="200" android:name="com.bugsee.capacitor.WrapperEarlyRegistrationProvider"/>
    <provider android:authorities="x.c" android:directBootAware="true" android:exported="false" android:initOrder="100" android:name="com.bugsee.library.BugseeInitProvider"/>
  </application>
</manifest>`;

describe('checkMergedManifest', () => {
  it('accepts a plugin-applied manifest: the wrapper provider, the core provider and the hold survived, no NDK provider, the plugin\'s build id present', () => {
    expect(checkMergedManifest(MANIFEST)).toEqual([]);
  });
  it('expects the NDK module\'s provider to be gone (the plugin-applied state) and fails when it is back', () => {
    const withNdk = MANIFEST.replace('</application>', '<provider android:authorities="x.n" android:exported="false" android:initOrder="200" android:name="com.bugsee.library.BugseeNdkInitProvider"/></application>');
    expect(withNdk).not.toBe(MANIFEST);
    expect(checkMergedManifest(withNdk).join()).toMatch(/NDK module's provider is still in the plugin-applied manifest \(1 found/);
  });
  it('does not count an NDK provider nested in another component', () => {
    const nested = MANIFEST.replace('</application>', '<service android:name="x.S"><provider android:name="com.bugsee.library.BugseeNdkInitProvider"/></service></application>');
    expect(nested).not.toBe(MANIFEST);
    expect(checkMergedManifest(nested)).toEqual([]);
  });
  it('does not count a commented-out NDK provider', () => {
    const commented = MANIFEST.replace('</application>', '<!-- <provider android:name="com.bugsee.library.BugseeNdkInitProvider"/> --></application>');
    expect(commented).not.toBe(MANIFEST);
    expect(checkMergedManifest(commented)).toEqual([]);
  });
  it('fails a manifest of a host without the plugin (NDK provider present, no fallback build id) on both counts', () => {
    const bare = MANIFEST.replace(/ *<meta-data android:name="com.bugsee.android.BUILD_UUID"[^>]*>\n/, '').replace('</application>', '<provider android:authorities="x.n" android:exported="false" android:initOrder="200" android:name="com.bugsee.library.BugseeNdkInitProvider"/></application>');
    expect(bare).not.toContain('BUILD_UUID');
    expect(bare).toContain('BugseeNdkInitProvider');
    const out = checkMergedManifest(bare);
    expect(out).toHaveLength(2);
    expect(out.join('\n')).toMatch(/NDK module's provider is still/);
    expect(out.join('\n')).toMatch(/BUILD_UUID/);
  });
  it('fails when the plugin removed the wrapper provider (a commented-out copy does not count)', () => {
    const gone = MANIFEST.replace(/ *<provider[^>]*WrapperEarlyRegistrationProvider"\/>\n/, '');
    expect(checkMergedManifest(gone).join('\n')).toMatch(/appears 0 times/);
  });
  it('counts only direct children of <application>: a hold or provider nested in a component is not the application\'s', () => {
    const nested = MANIFEST.replace('<meta-data android:name="com.bugsee.wrapper-hold" android:value="true"/>', '<activity android:name="x.A"><meta-data android:name="com.bugsee.wrapper-hold" android:value="true"/></activity>');
    expect(checkMergedManifest(nested).join()).toMatch(/wrapper-hold/);
    const nestedProvider = MANIFEST.replace(/<provider[^>]*WrapperEarlyRegistrationProvider"\/>/, '<service android:name="x.S"><provider android:initOrder="200" android:exported="false" android:name="com.bugsee.capacitor.WrapperEarlyRegistrationProvider"/></service>');
    expect(checkMergedManifest(nestedProvider).join()).toMatch(/appears 0 times/);
  });
  it('fails on a changed initOrder, an exported provider, a missing core provider or a missing hold', () => {
    expect(checkMergedManifest(MANIFEST.replace('android:initOrder="200"', 'android:initOrder="50"')).join()).toMatch(/initOrder 200.*before the core/);
    expect(checkMergedManifest(MANIFEST.replace('android:exported="false" android:initOrder="200"', 'android:exported="true" android:initOrder="200"')).join()).toMatch(/exported/);
    expect(checkMergedManifest(MANIFEST.replace('com.bugsee.library.BugseeInitProvider', 'x.Other')).join()).toMatch(/core SDK provider appears 0/);
    expect(checkMergedManifest(MANIFEST.replace('android:value="true"', 'android:value="false"')).join()).toMatch(/wrapper-hold/);
  });
});

describe('checkMergedManifest: the manifest must be the plugin\'s output', () => {
  it('fails on a manifest the plugin did not rewrite (no fallback build id meta-data), even when the provider is there', () => {
    const untouched = MANIFEST.replace(/ *<meta-data android:name="com.bugsee.android.BUILD_UUID"[^>]*>\n/, '');
    expect(untouched).not.toBe(MANIFEST);
    expect(checkMergedManifest(untouched).join()).toMatch(/BUILD_UUID.*not the Bugsee plugin/);
  });
});

const LISTING = `releaseRuntimeClasspath - Runtime classpath of compilation 'release'.
+--- project :bugsee-capacitor
|    +--- com.bugsee:bugsee-android:7.7.0
|    \--- com.bugsee:bugsee-android-ndk:7.7.0
|         \--- com.bugsee:bugsee-android:7.7.0
+--- com.bugsee:bugsee-android:7.7.0
\--- com.bugsee:bugsee-android-ndk:7.7.0 (*)
`;

describe('checkSdkConvergence', () => {
  it('accepts every Bugsee artefact at the pinned version', () => {
    expect(checkSdkConvergence(LISTING, '7.7.0')).toEqual([]);
  });
  it('fails when the plugin brings another version (conflict resolution shown with an arrow)', () => {
    const bumped = LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', '+--- com.bugsee:bugsee-android:7.8.0 -> 7.9.0\n');
    const out = checkSdkConvergence(bumped, '7.7.0').join('\n');
    expect(out).toMatch(/requested as 7.8.0 and resolved to 7.9.0/);
    expect(out).toMatch(/resolves to 7.9.0, the pin is 7.7.0/);
    expect(checkSdkConvergence(LISTING, '7.8.0').length).toBeGreaterThan(0);
  });
  it('fails a node that failed to resolve, with or without a version', () => {
    const failed = LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', '+--- com.bugsee:bugsee-android:7.7.0 FAILED\n');
    expect(checkSdkConvergence(failed, '7.7.0')).toEqual(['bugsee-android:7.7.0 failed to resolve (FAILED in the dependency listing)']);
    const bare = LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', '+--- com.bugsee:bugsee-android FAILED\n');
    expect(checkSdkConvergence(bare, '7.7.0')).toEqual(['bugsee-android failed to resolve (FAILED in the dependency listing)']);
  });
  it('reads a rich version constraint: a held strict pin passes, a strict pin that resolved elsewhere or to another version fails', () => {
    const held = LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', '+--- com.bugsee:bugsee-android:{strictly 7.7.0} -> 7.7.0\n');
    expect(checkSdkConvergence(held, '7.7.0')).toEqual([]);
    const bare = LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', '+--- com.bugsee:bugsee-android:{strictly 7.7.0}\n');
    expect(checkSdkConvergence(bare, '7.7.0')).toEqual([]);
    const other = LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', '+--- com.bugsee:bugsee-android:{strictly 7.6.0} -> 7.7.0\n');
    expect(checkSdkConvergence(other, '7.7.0')).toEqual(['bugsee-android was requested as 7.6.0 and resolved to 7.7.0']);
    const wrong = LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', '+--- com.bugsee:bugsee-android:{strictly 7.6.0}\n');
    expect(checkSdkConvergence(wrong, '7.7.0')).toEqual(['bugsee-android resolves to 7.6.0, the pin is 7.7.0']);
    const required = LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', '+--- com.bugsee:bugsee-android:{require 7.6.0; reject 7.7.0} -> 7.9.0\n');
    expect(checkSdkConvergence(required, '7.7.0').join('\n')).toMatch(/requested as 7.6.0 and resolved to 7.9.0/);
  });
  it('reads the preferred version of a range constraint, and judges a range only by what it resolved to', () => {
    const preferred = LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', '+--- com.bugsee:bugsee-android:{strictly [7.0,8.0[; prefer 7.7.0} -> 7.7.0\n');
    expect(checkSdkConvergence(preferred, '7.7.0')).toEqual([]);
    const range = LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', '+--- com.bugsee:bugsee-android:{strictly [7.0,8.0[} -> 7.7.0\n');
    expect(checkSdkConvergence(range, '7.7.0')).toEqual([]);
    const exactWins = LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', '+--- com.bugsee:bugsee-android:{require 7.7.0; prefer 7.6.0} -> 7.7.0\n');
    expect(checkSdkConvergence(exactWins, '7.7.0')).toEqual([]);
    const moved = LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', '+--- com.bugsee:bugsee-android:{strictly [7.0,8.0[} -> 7.9.0\n');
    expect(checkSdkConvergence(moved, '7.7.0')).toEqual(['bugsee-android resolves to 7.9.0, the pin is 7.7.0']);
  });
  it('judges a plain dynamic version only by what it resolved to', () => {
    for (const written of ['7.+', '[7.0,8.0)', 'latest.release']) {
      expect(checkSdkConvergence(LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', `+--- com.bugsee:bugsee-android:${written} -> 7.7.0\n`), '7.7.0')).toEqual([]);
      expect(checkSdkConvergence(LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', `+--- com.bugsee:bugsee-android:${written} -> 7.9.0\n`), '7.7.0')).toEqual(['bugsee-android resolves to 7.9.0, the pin is 7.7.0']);
    }
  });
  it('reports a rich constraint that names no version and resolved to none', () => {
    const none = LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', '+--- com.bugsee:bugsee-android:{reject 7.6.0}\n');
    expect(checkSdkConvergence(none, '7.7.0')).toEqual(['bugsee-android has no readable version in the dependency listing']);
  });
  it('judges a constraint line but does not take it for the artefact being on the classpath', () => {
    const only = '+--- com.bugsee:bugsee-android:{strictly 7.7.0} -> 7.7.0 (c)\n+--- com.bugsee:bugsee-android-ndk:7.7.0 (c)\n';
    expect(checkSdkConvergence(only, '7.7.0')).toEqual([
      'no com.bugsee:bugsee-android artefact in the dependency listing',
      'no com.bugsee:bugsee-android-ndk artefact in the dependency listing',
    ]);
    expect(checkSdkConvergence('+--- com.bugsee:bugsee-android:7.6.0 (c)\n', '7.7.0')).toContain('bugsee-android resolves to 7.6.0, the pin is 7.7.0');
  });
  it('names a project substitution as such', () => {
    expect(checkSdkConvergence(LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', '+--- com.bugsee:bugsee-android:7.7.0 -> project :sdk\n'), '7.7.0')).toEqual([
      'bugsee-android was requested as 7.7.0 and resolved to project :sdk',
      'bugsee-android resolves to project :sdk, the pin is 7.7.0',
    ]);
  });
  it('skips a node that was only declared (n) and does not count it as seen', () => {
    expect(checkSdkConvergence('+--- com.bugsee:bugsee-android (n)\n+--- com.bugsee:bugsee-android-ndk:7.6.0 (n)\n', '7.7.0')).toEqual([
      'no com.bugsee:bugsee-android artefact in the dependency listing',
      'no com.bugsee:bugsee-android-ndk artefact in the dependency listing',
    ]);
    expect(checkSdkConvergence(`${LISTING}+--- com.bugsee:bugsee-android (n)\n`, '7.7.0')).toEqual([]);
  });
  it('reads the markers Gradle appends: (*), (c), and reports both a conflict and a failure on one node', () => {
    const marked = LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', '+--- com.bugsee:bugsee-android:{strictly 7.7.0} -> 7.7.0 (c)\n').replace('com.bugsee:bugsee-android-ndk:7.7.0 (*)', 'com.bugsee:bugsee-android-ndk:7.7.0 (c)');
    expect(checkSdkConvergence(marked, '7.7.0')).toEqual([]);
    const both = LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', '+--- com.bugsee:bugsee-android:7.8.0 -> 7.9.0 FAILED\n');
    expect(checkSdkConvergence(both, '7.7.0')).toEqual([
      'bugsee-android:7.8.0 failed to resolve (FAILED in the dependency listing)',
      'bugsee-android was requested as 7.8.0 and resolved to 7.9.0',
      'bugsee-android resolves to 7.9.0, the pin is 7.7.0',
    ]);
    const open = LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', '+--- com.bugsee:bugsee-android:+ FAILED\n');
    expect(checkSdkConvergence(open, '7.7.0')).toEqual(['bugsee-android:+ failed to resolve (FAILED in the dependency listing)']);
    expect(checkSdkConvergence(`${LISTING}+--- com.bugsee:bugsee-android:7.7.0 -> 7.9.0 (*)\n`, '7.7.0').join()).toMatch(/resolved to 7.9.0/);
  });
  it('reads a versionless node settled by a constraint, and does not take the Gradle plugin\'s own artefact for the SDK', () => {
    const versionless = LISTING.replace('+--- com.bugsee:bugsee-android:7.7.0\n', '+--- com.bugsee:bugsee-android -> 7.7.0\n');
    expect(checkSdkConvergence(versionless, '7.7.0')).toEqual([]);
    expect(checkSdkConvergence(`${LISTING}+--- com.bugsee:bugsee-android-gradle-plugin:4.1.2\n`, '7.7.0')).toEqual([]);
  });
  it('fails on an empty listing instead of passing vacuously', () => {
    expect(checkSdkConvergence('FAILURE: Build failed', '7.7.0')).toEqual([
      'no com.bugsee:bugsee-android artefact in the dependency listing',
      'no com.bugsee:bugsee-android-ndk artefact in the dependency listing',
    ]);
  });
  it('requires both artefacts: a listing with only one of them fails', () => {
    expect(checkSdkConvergence('+--- com.bugsee:bugsee-android:7.7.0\n', '7.7.0')).toEqual(['no com.bugsee:bugsee-android-ndk artefact in the dependency listing']);
    expect(checkSdkConvergence('+--- com.bugsee:bugsee-android-ndk:7.7.0\n', '7.7.0')).toEqual(['no com.bugsee:bugsee-android artefact in the dependency listing']);
  });
});
