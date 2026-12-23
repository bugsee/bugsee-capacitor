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
  it('accepts a manifest where the provider, the core provider and the hold survived', () => {
    expect(checkMergedManifest(MANIFEST)).toEqual([]);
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
