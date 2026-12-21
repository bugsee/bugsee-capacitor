#!/usr/bin/env node
// Refreshes the committed option-manifest fixtures from the network (the only step that needs it). Reads the pinned versions from
// versions.json, downloads https://download.bugsee.com/sdk/options/<platform>/<version>.json (override the base with
// BUGSEE_OPTIONS_MANIFEST_BASE), replaces the fixtures and checksums.json, and then regenerates the tables. A manifest that cannot be
// fetched or identified fails before any fixture is replaced. If the new manifests then fail the generator's own rules, the fixtures
// are already replaced: review them with git and fix or revert.
//
//   node tools/options/refresh-fixtures.mjs
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { FIXTURES, NEXT, readPins } from './generate.mjs';

const BASE = (process.env.BUGSEE_OPTIONS_MANIFEST_BASE ?? 'https://download.bugsee.com/sdk/options').replace(/\/+$/, '');
const pins = readPins();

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
    await new Promise((res) => setTimeout(res, attempt * 2000));
  }
  throw new Error(`cannot fetch ${url}: ${failure}`);
}

// Fetch and validate everything first; only then touch the fixtures, so a failure leaves them as they were.
const fetched = [];
for (const platform of ['android', 'ios']) {
  const bytes = await fetchManifest(`${BASE}/${platform}/${pins[platform]}.json`);
  const m = JSON.parse(bytes.toString('utf8'));
  if (m.sdk !== platform || m.sdkVersion !== pins[platform]) throw new Error(`${platform}: manifest says ${m.sdk} ${m.sdkVersion}, pinned ${pins[platform]}`);
  fetched.push([platform, bytes]);
}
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
