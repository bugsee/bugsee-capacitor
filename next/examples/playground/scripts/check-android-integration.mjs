#!/usr/bin/env node
// Checks of a built Playground Android project once the Bugsee Gradle plugin is applied (issues 98 and 116):
//   1. the merged manifest still has the wrapper's early-registration provider (the plugin rewrites the merged manifest),
//   2. the Bugsee SDK artefacts resolve to the version this repository pins (the plugin can add the SDK itself),
//   3. the NDK module's own init provider is gone: the plugin removes it, and in an emulator run there was no sign of native crash capture
//      before the SDK's launch (a signal crash, see next/docs/status.md). A bare host without the plugin keeps that provider; the
//      Android harness (`harnessCheck`) asserts that state, this script asserts the plugin-applied one. This is a manifest check only: no CI job
//      crashes an app, so that the SDK's launch really starts native capture rests on the manual emulator run in next/docs/status.md.
// Usage: node scripts/check-android-integration.mjs <merged AndroidManifest.xml> <`gradlew :app:dependencies` output> <android sdk version>
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const PROVIDER = 'com.bugsee.capacitor.WrapperEarlyRegistrationProvider';
const CORE_PROVIDER = 'com.bugsee.library.BugseeInitProvider';
const NDK_PROVIDER = 'com.bugsee.library.BugseeNdkInitProvider';

/**
 * The attributes of every `<tag ...>` element that is a DIRECT child of `<application>`, as name -> value maps (comments are skipped; the merged
 * manifest is machine written). A same-named element nested in an activity or service is not the application's and is not returned.
 */
function applicationChildren(xml, tag) {
  const bare = xml.replace(/<!--[\s\S]*?-->/g, '');
  const out = [];
  const stack = [];
  for (const m of bare.matchAll(/<(\/?)([A-Za-z_][\w:.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g)) {
    const [, closing, name, rest, selfClosing] = m;
    if (closing) {
      stack.pop();
      continue;
    }
    if (name === tag && stack[stack.length - 1] === 'application') {
      const attrs = {};
      for (const a of rest.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*"([^"]*)"/g)) attrs[a[1]] = a[2];
      out.push(attrs);
    }
    if (!selfClosing) stack.push(name);
  }
  return out;
}

/**
 * Problems with the merged manifest of the host app; an empty list means: the wrapper provider is there once (initOrder 200, not exported, a higher
 * initOrder than the core provider so that it runs first), the startup hold is true, the NDK module's provider is gone and the plugin's build id
 * meta-data is there.
 */
export function checkMergedManifest(xml) {
  const problems = [];
  const providers = applicationChildren(xml, 'provider');
  const mine = providers.filter((p) => p['android:name'] === PROVIDER);
  if (mine.length !== 1) problems.push(`the wrapper provider appears ${mine.length} times in the merged manifest, expected 1`);
  else {
    if (mine[0]['android:initOrder'] !== '200') problems.push('the wrapper provider is not at initOrder 200');
    if (mine[0]['android:exported'] !== 'false') problems.push('the wrapper provider is not exported="false"');
  }
  const core = providers.filter((p) => p['android:name'] === CORE_PROVIDER);
  if (core.length !== 1) problems.push(`the core SDK provider appears ${core.length} times, expected 1`);
  else if (mine.length === 1 && !(Number(mine[0]['android:initOrder']) > Number(core[0]['android:initOrder']))) {
    problems.push('the wrapper provider does not run before the core SDK provider');
  }
  // The plugin-applied state: the NDK module's provider is removed (a bare host keeps it, see the harness). If a plugin release stops removing it,
  // this fails on purpose: the state in the docs and in next/docs/status.md has to be looked at again.
  const ndk = providers.filter((p) => p['android:name'] === NDK_PROVIDER);
  if (ndk.length !== 0) problems.push(`the NDK module's provider is still in the plugin-applied manifest (${ndk.length} found, expected none: the plugin removes it)`);
  // Proof that this is the manifest AFTER the Bugsee plugin's transform: only the plugin adds its fallback build id meta-data.
  const buildId = applicationChildren(xml, 'meta-data').filter((m) => m['android:name'] === 'com.bugsee.android.BUILD_UUID');
  if (buildId.length !== 1) problems.push('the manifest has no com.bugsee.android.BUILD_UUID meta-data: it is not the Bugsee plugin\'s output (is the plugin applied?)');
  const hold = applicationChildren(xml, 'meta-data').filter((m) => m['android:name'] === 'com.bugsee.wrapper-hold');
  if (hold.length !== 1 || hold[0]['android:value'] !== 'true') problems.push('the com.bugsee.wrapper-hold meta-data is missing or not true');
  return problems;
}

/**
 * Problems with the Bugsee artefacts in a `gradlew :app:dependencies [--configuration releaseRuntimeClasspath]` listing: every
 * com.bugsee:bugsee-android and bugsee-android-ndk node must be the pinned version, with no version conflict resolution (`->`) in either direction
 * and no node that failed to resolve (`FAILED`). A version written as a rich constraint (`{strictly 7.7.0}`, `{require 7.7.0}`, `{prefer 7.7.0}`) is
 * read as that version: `{strictly 7.7.0} -> 7.7.0` is a pin that held, not a conflict, while a result other than the requested version is.
 */
export function checkSdkConvergence(listing, pinned) {
  const problems = [];
  const seen = new Set();
  for (const m of listing.matchAll(/com\.bugsee:(bugsee-android(?:-ndk)?)(?![\w-])(?::(\{[^}\n]*\}|[^\s{]+))?([^\n]*)/g)) {
    const [, artefact, written, rest] = m;
    // `(n)`: declared in a configuration that is never resolved (a plain `:app:dependencies` lists those): nothing was resolved, so nothing to judge.
    if (/\(n\)/.test(rest)) continue;
    // `(c)`: a constraint, which does not put the module on the classpath: its version is judged, but it is not the artefact being there.
    if (!/\(c\)/.test(rest)) seen.add(artefact);
    const isRich = written?.startsWith('{') ?? false;
    // The version a rich constraint names: its strictly/require value, unless that is a range and a preference narrows it (`{strictly [7.0,8.0[; prefer 7.7.0}`).
    const exact = isRich ? /(?:strictly|require)\s+([^\s;}]+)/.exec(written) : null;
    const preferred = isRich ? /prefer\s+([^\s;}]+)/.exec(written) : null;
    const rich = exact && !(preferred && /[[\]()+,]/.test(exact[1])) ? exact : (preferred ?? exact);
    const requested = rich ? rich[1] : isRich ? undefined : written;
    const arrow = /->\s*(project\s+\S+|\S+)/.exec(rest)?.[1];
    const failed = /\bFAILED\b/.test(rest);
    // A range (`[7.0,8.0[`, `7.+`, `latest.release`) is not a version to compare with the result: only what it resolved to counts.
    const range = requested !== undefined && (/[[\]()+,]/.test(requested) || /^latest\./.test(requested));
    if (failed) problems.push(`${artefact}${requested ? `:${requested}` : ''} failed to resolve (FAILED in the dependency listing)`);
    const resolved = arrow ?? requested;
    if (arrow !== undefined && requested !== undefined && !range && (!rich || arrow !== requested)) problems.push(`${artefact} was requested as ${requested} and resolved to ${arrow}`);
    if (resolved !== undefined && resolved !== pinned && !(failed && arrow === undefined)) problems.push(`${artefact} resolves to ${resolved}, the pin is ${pinned}`);
    if (resolved === undefined && !failed) problems.push(`${artefact} has no readable version in the dependency listing`);
  }
  for (const artefact of ['bugsee-android', 'bugsee-android-ndk']) {
    if (!seen.has(artefact)) problems.push(`no com.bugsee:${artefact} artefact in the dependency listing`);
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [manifest, listing, pinned] = process.argv.slice(2);
  if (!manifest || !listing || !pinned) {
    console.error('usage: check-android-integration.mjs <merged manifest> <dependencies listing> <sdk version>');
    process.exit(2);
  }
  const problems = [...checkMergedManifest(readFileSync(manifest, 'utf8')), ...checkSdkConvergence(readFileSync(listing, 'utf8'), pinned)];
  for (const p of problems) console.error(`FAIL: ${p}`);
  if (problems.length > 0) process.exit(1);
  console.log(`android integration OK: wrapper provider and hold in the merged manifest, the NDK provider removed by the plugin, Bugsee artefacts at ${pinned}`);
}
