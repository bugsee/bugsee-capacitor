// The build-token check (contract A48). The build integrations record a short one-way fingerprint of the app token they upload symbols and
// build records for; after a successful launch the facade asks native for it and compares it with the token launch() was given. A
// difference means crashes reach one Bugsee application and native symbols and build records sit in another. The token itself is never
// stored, sent over the bridge or written to a log: only the fingerprint is, and the diagnostic line carries no value at all.
import type { BugseeWrapperBridge, DiagnosticSink } from './core/index.js';
import { sha256Hex } from './sha256.js';

/** Length of the fingerprint in hex characters (the first 8 bytes of the SHA-256 of the trimmed token). */
export const FINGERPRINT_LENGTH = 16;

const SHAPE = /^[0-9a-f]{16}$/;

/** Whitespace the build tools trim from a token: space, tab, CR and LF. */
const trimToken = (token: string): string => token.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');

/** The fingerprint of a token, or null for a blank one. */
export function tokenFingerprint(token: string): string | null {
  const trimmed = trimToken(token);
  return trimmed === '' ? null : sha256Hex(trimmed).slice(0, FINGERPRINT_LENGTH);
}

export type BuildTokenVerdict = 'match' | 'mismatch' | 'notApplicable';

/** Compares what the build recorded (`''`, null or an unusable value: nothing was recorded) with the launch token. */
export function buildTokenVerdict(recorded: unknown, token: string): BuildTokenVerdict {
  if (typeof recorded !== 'string') return 'notApplicable';
  const wanted = recorded.trim().toLowerCase();
  if (!SHAPE.test(wanted)) return 'notApplicable';
  const own = tokenFingerprint(token);
  if (own === null) return 'notApplicable';
  return own === wanted ? 'match' : 'mismatch';
}

export interface BuildTokenDeps {
  readonly bridge: () => BugseeWrapperBridge;
  readonly sink?: DiagnosticSink;
}

/**
 * Asks native for the recorded fingerprint and emits one diagnostic line on a mismatch. Never rejects and never throws: a failed read, an
 * absent fingerprint and a match are all silent, because most builds (no symbol upload, a CI that uploads separately) record nothing.
 */
export async function checkBuildToken(deps: BuildTokenDeps, token: string): Promise<BuildTokenVerdict> {
  let verdict: BuildTokenVerdict = 'notApplicable';
  try {
    const answer = await deps.bridge().getBuildTokenFingerprint({});
    verdict = buildTokenVerdict((answer as { fingerprint?: unknown } | null | undefined)?.fingerprint, token);
    if (verdict === 'mismatch') deps.sink?.('bugsee: launch.token differs from the build token (native symbols and build records go to another app)');
  } catch {
    // a diagnostic only
  }
  return verdict;
}
