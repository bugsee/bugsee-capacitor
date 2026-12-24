#!/usr/bin/env node
// Refreshes the committed option-manifest fixtures from the network (the only step that needs it). Reads the pinned versions from
// versions.json, downloads https://download.bugsee.com/sdk/options/<platform>/<version>.json (override the base with
// BUGSEE_OPTIONS_MANIFEST_BASE), replaces the fixtures and checksums.json, and then regenerates the tables. Both manifests are checked by
// the generator's full rules (a trial generation in memory) before any fixture is replaced: a manifest that cannot be fetched, identified
// or accepted leaves the tree as it was.
//
//   node tools/options/refresh-fixtures.mjs           download and replace the committed copies, then regenerate the tables
//   node tools/options/refresh-fixtures.mjs --check   download and compare with the committed copies, byte for byte; write nothing,
//                                                     exit 1 on a difference or a failed download, 2 on an unknown argument (a published manifest is immutable,
//                                                     so a difference means the pin moved without a refresh or a copy was edited)
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { FIXTURES, NEXT, generate, readPins } from './generate.mjs';

const BASE = (process.env.BUGSEE_OPTIONS_MANIFEST_BASE ?? 'https://download.bugsee.com/sdk/options').replace(/\/+$/, '');
const args = process.argv.slice(2);
const check = args.includes('--check');
const USAGE = 'usage: node tools/options/refresh-fixtures.mjs [--check]';

async function fetchManifest(url) {
  let failure = '';
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (r.ok) return Buffer.from(await r.arrayBuffer());
      failure = `HTTP ${r.status}`;
      if (r.status === 403 || r.status === 404) break; // a missing manifest does not appear by asking again
    } catch (e) {
      failure = e.message;
    }
    if (attempt === 4) break;
    await new Promise((res) => setTimeout(res, attempt * 2000));
  }
  throw new Error(`cannot fetch ${url}: ${failure}`);
}

async function main() {
  const unknown = args.filter((a) => a !== '--check' && a !== '-h' && a !== '--help');
  if (unknown.length > 0) {
    console.error(`refresh-fixtures: unknown argument ${unknown.join(' ')} (${USAGE})`);
    process.exitCode = 2;
    return;
  }
  if (args.includes('-h') || args.includes('--help')) {
    console.log(USAGE);
    return;
  }
  const pins = readPins();
  if (check) console.log(`refresh-fixtures: comparing with ${BASE}`);
  // Fetch and validate everything first; only then touch the fixtures, so a failure leaves them as they were.
  const fetched = [];
  const failures = [];
  for (const platform of ['android', 'ios']) {
    try {
      fetched.push([platform, await fetchManifest(`${BASE}/${platform}/${pins[platform]}.json`)]);
    } catch (e) {
      if (!check) throw e;
      failures.push(e instanceof Error ? e.message : String(e)); // --check reports every platform, not only the first failure
    }
  }
  if (check) {
    // Compare first: a manifest that differs is reported as a difference whatever else is wrong with it. Nothing is written.
    const differing = [];
    for (const [platform, bytes] of fetched) {
      const file = join(FIXTURES, platform, `${pins[platform]}.json`);
      const present = existsSync(file);
      const same = present && Buffer.compare(readFileSync(file), bytes) === 0;
      console.log(`${platform} ${pins[platform]}: ${same ? 'the committed copy matches the published manifest' : present ? 'DIFFERS from the published manifest' : 'DIFFERS: no committed copy (the published manifest exists)'}`);
      if (!same) differing.push(`${platform}/${pins[platform]}.json`);
    }
    for (const f of failures) console.error(`refresh-fixtures: ${f}`);
    if (differing.length > 0) {
      console.error(`refresh-fixtures: ${differing.join(', ')} differ from the published manifests; run node tools/options/refresh-fixtures.mjs and review the diff`);
    }
    process.exitCode = differing.length > 0 || failures.length > 0 ? 1 : 0;
    return;
  }
  // The full generator rules (identity, schema, option rules, rendering) on the downloads, before anything is written.
  generate(Object.fromEntries(fetched));
  const sums = {};
  for (const [platform, bytes] of fetched) {
    const dir = join(FIXTURES, platform);
    mkdirSync(dir, { recursive: true });
    for (const old of readdirSync(dir)) rmSync(join(dir, old));
    writeFileSync(join(dir, `${pins[platform]}.json`), bytes);
    sums[`${platform}/${pins[platform]}.json`] = createHash('sha256').update(bytes).digest('hex');
    console.log(`${platform} ${pins[platform]} ${sums[`${platform}/${pins[platform]}.json`]}`);
  }
  writeFileSync(join(FIXTURES, 'checksums.json'), JSON.stringify(sums, null, 2) + '\n');
  execFileSync(process.execPath, [join(NEXT, 'tools/options/generate.mjs')], { stdio: 'inherit' });
}

try {
  await main();
} catch (e) {
  console.error(`refresh-fixtures: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
}
