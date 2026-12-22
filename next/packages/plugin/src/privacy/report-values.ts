// Value rules for what customers put on a report or the SDK identity: attributes, severity, labels, attachments, user id.
// All checks run in the wrapper BEFORE anything crosses the bridge. Errors name the PATH (an attribute name, a field) and never the value.
//
//  - Attributes: string | number | boolean only. Numbers must be finite with |v| < 2^63. The bound is printed as an exact decimal derived
//    from BigInt; the offending value is NEVER printed (1e19 prints as 10000000000000000000 and 2^63 as 9223372036854776000 under ordinary
//    conversion, so a message built from the value would lie).
//  - String values: capped at 1024 UTF-16 units by wrapper policy; long values should be verified by read-back.
//  - Read-back: Android may widen numbers to a 32-bit float on read-back (0.1 reads back as 0.10000000149011612); compare with
//    Math.fround. iOS reads back the number unchanged.
//  - Severity: an integer in the range both platforms share. iOS 0 means unset (mapped to "unset" on iOS only); a read never throws
//    (`readSeverity` returns set/unset/invalid).
//  - Labels: "set" is a native atomic replace; never emulate it with clear-then-add. The length and count caps below are wrapper policy
//    (bridge-contract A16).
//  - Attachments (bridge-contract A14): wrapper policy, enforced by the wrapper: 5 attachments, 3 MB each. DATA attachments are checked
//    in JS (`describeDataAttachment`); PATH attachments are NOT size-checked in JS (it cannot know a file's size): they carry
//    `sizeUnknown: true` (`describePathAttachment`) and native reads the file with a bound of 3 MB + 1 byte and rejects `bugsee.addAttachment.invalid` over 3 MB.
//    The count of 5 is held in JS through `AttachmentBudget.reserve/commit/release`, so concurrent adds cannot exceed it, and native
//    counts every attachment the report holds (A37). Exactly 3 MB is accepted; an empty attachment is accepted.
//  - User identifier: '' means "clear" on both platforms; '' and null read back as "none".

import { enumsData } from './generated/data.js';
import { CodeOnlyError, printableIdentifier, replaceLoneSurrogates } from './safety.js';

export type Platform = 'android' | 'ios';

export type ReportValueReason =
  | 'type'
  | 'non-finite'
  | 'range'
  | 'length'
  | 'empty'
  | 'count'
  | 'size'
  | 'path'
  | 'encoding'
  | 'collision';

/** A validation failure. The message names the path and the rule, never the value. */
export class ReportValueError extends Error {
  readonly path: string;
  readonly reason: ReportValueReason;
  constructor(path: string, reason: ReportValueReason, detail: string) {
    super(`${printableIdentifier(path)}: ${detail}`);
    this.name = 'ReportValueError';
    this.path = printableIdentifier(path);
    this.reason = reason;
  }
}

// ---------------------------------------------------------------------------------------------------------------- attributes

/** 2^63 as an exact decimal string, derived from BigInt (never from a Number). */
export const INT64_BOUND_DECIMAL: string = (1n << 63n).toString();
const INT64_BOUND_NUMBER = 2 ** 63;

export const ATTRIBUTE_MAX_STRING_UNITS = 1024;
/** Wrapper policy threshold: plain ASCII strings up to this length need no extra verification; longer or non-ASCII values should be verified by read-back. */
export const ATTRIBUTE_SAFE_ASCII_CHARS = 800;
export const ATTRIBUTE_NAME_MAX_UNITS = 1024; // wrapper-chosen

export type AttributeValue = string | number | boolean;

export function validateAttributeName(name: unknown, path = 'attribute name'): string {
  if (typeof name !== 'string') throw new ReportValueError(path, 'type', 'name must be a string');
  if (name === '') throw new ReportValueError(path, 'empty', 'name must not be empty');
  if (name.length > ATTRIBUTE_NAME_MAX_UNITS) {
    throw new ReportValueError(path, 'length', `name exceeds ${ATTRIBUTE_NAME_MAX_UNITS} UTF-16 units`);
  }
  return replaceLoneSurrogates(name);
}

/** Validate one attribute value. `path` is the attribute name (a developer-chosen identifier). Strings are returned with lone surrogates replaced. */
export function validateAttributeValue(path: string, value: unknown): AttributeValue {
  switch (typeof value) {
    case 'boolean':
      return value;
    case 'number':
      if (!Number.isFinite(value)) throw new ReportValueError(path, 'non-finite', 'must be a finite number');
      if (Math.abs(value) >= INT64_BOUND_NUMBER) {
        throw new ReportValueError(path, 'range', `magnitude must be below ${INT64_BOUND_DECIMAL} (2^63)`);
      }
      return value;
    case 'string': {
      const clean = replaceLoneSurrogates(value);
      if (clean.length > ATTRIBUTE_MAX_STRING_UNITS) {
        throw new ReportValueError(path, 'length', `string exceeds ${ATTRIBUTE_MAX_STRING_UNITS} UTF-16 units`);
      }
      return clean;
    }
    default:
      throw new ReportValueError(path, 'type', 'must be a string, number or boolean');
  }
}

/** Validate a whole attribute record. Returns a fresh object with sanitised names and values. */
export function validateAttributes(attrs: unknown, path = 'attributes'): Record<string, AttributeValue> {
  if (attrs === null || typeof attrs !== 'object' || Array.isArray(attrs)) {
    throw new ReportValueError(path, 'type', 'must be an object');
  }
  const out: Record<string, AttributeValue> = Object.create(null) as Record<string, AttributeValue>;
  let keys: string[];
  try {
    keys = Object.keys(attrs);
  } catch {
    throw new CodeOnlyError('bugsee.attributes.invalid'); // a Proxy whose trap threw: its text is dropped
  }
  for (const k of keys) {
    const name = validateAttributeName(k, `${path}.name`);
    if (name in out) throw new ReportValueError(path, 'collision', 'two names collide after sanitising');
    let raw: unknown;
    try {
      raw = (attrs as Record<string, unknown>)[k];
    } catch {
      // A throwing getter: its message (which may carry the value) is never read.
      throw new CodeOnlyError('bugsee.attributes.invalid');
    }
    out[name] = validateAttributeValue(k, raw);
  }
  return { ...out };
}

/**
 * 'safe' = plain ASCII within the wrapper-policy threshold; 'unverified' = anything else that passed the 1024-unit check (verify by read-back).
 */
export function attributeStringBand(value: string): 'safe' | 'unverified' {
  // eslint-disable-next-line no-control-regex
  return value.length <= ATTRIBUTE_SAFE_ASCII_CHARS && /^[\u0000-\u007f]*$/.test(value) ? 'safe' : 'unverified';
}

export interface ReadbackResult {
  /** The SDK holds the value that was sent (allowing the Android float widening). */
  readonly match: boolean;
  /** match is true only because Android widened the number to a 32-bit float. */
  readonly widened: boolean;
}

/**
 * Compare what was sent with what the SDK reads back. `sent` is the value AFTER validateAttributeValue.
 *
 *
 * Android widening (a platform difference): a sent double may read back as Math.fround(sent) (0.1 -> 0.10000000149011612). That counts as a match with widened = true. iOS stores a double: exact only.
 * A null/undefined read is a mismatch. Types never coerce: true !== 1.
 */
export function compareAttributeReadback(platform: Platform, sent: AttributeValue, read: unknown): ReadbackResult {
  const no: ReadbackResult = { match: false, widened: false };
  if (read === null || read === undefined) return no;
  if (typeof sent !== typeof read) return no;
  if (typeof sent === 'number') {
    const r = read as number;
    if (r === sent) return { match: true, widened: false };
    if (platform === 'android' && r === Math.fround(sent)) return { match: true, widened: true };
    return no;
  }
  return { match: sent === read, widened: false };
}

// ------------------------------------------------------------------------------------------------------------------ severity

function platformValues(platform: Platform): number[] {
  const table = platform === 'android' ? enumsData.android['IssueSeverity'] : enumsData.ios['BugseeSeverityLevel'];
  if (!table) throw new CodeOnlyError('bugsee.reportValues.failed');
  return Object.values(table).map(Number);
}

const SEVERITY_SETS = { android: platformValues('android'), ios: platformValues('ios') };
/** Severity range both platforms accept, derived from the generated enums (never hand-written). */
export const SEVERITY_MIN = Math.max(Math.min(...SEVERITY_SETS.android), Math.min(...SEVERITY_SETS.ios));
export const SEVERITY_MAX = Math.min(Math.max(...SEVERITY_SETS.android), Math.max(...SEVERITY_SETS.ios));

/** An integer in [SEVERITY_MIN, SEVERITY_MAX]. Anything else throws (the iOS setter would ignore it and only log). */
export function validateSeverity(value: unknown, path = 'severity'): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new ReportValueError(path, 'type', 'must be an integer');
  if (value < SEVERITY_MIN || value > SEVERITY_MAX) {
    throw new ReportValueError(path, 'range', `must be between ${SEVERITY_MIN} and ${SEVERITY_MAX}`);
  }
  return value;
}

export type SeverityRead =
  | { readonly kind: 'set'; readonly value: number }
  | { readonly kind: 'unset' }
  | { readonly kind: 'invalid' };

/**
 * Read a severity back from native. NEVER throws (a bad read must not break a report read). iOS 0 is `unset` (safety net, see
 * header). Everything else outside 1..5 is `invalid`, including Android 0 (Android has no unset state) and non-integers: the caller
 * decides whether to log the class of anomaly; the value is not carried.
 */
export function readSeverity(platform: Platform, raw: unknown): SeverityRead {
  if (platform === 'ios' && raw === 0) return { kind: 'unset' };
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= SEVERITY_MIN && raw <= SEVERITY_MAX) return { kind: 'set', value: raw };
  return { kind: 'invalid' };
}

// -------------------------------------------------------------------------------------------------------------------- labels

export const LABEL_MAX_UNITS = 1024; // wrapper-chosen, no SDK limit found
export const LABELS_MAX_COUNT = 100; // wrapper-chosen, no SDK limit found

/** Validate a label list for an atomic replace. Returns a copy with lone surrogates replaced. Duplicates are kept. */
export function validateLabels(labels: unknown, path = 'labels'): string[] {
  if (!Array.isArray(labels)) throw new ReportValueError(path, 'type', 'must be an array of strings');
  if (labels.length > LABELS_MAX_COUNT) throw new ReportValueError(path, 'count', `at most ${LABELS_MAX_COUNT} labels`);
  return labels.map((l: unknown, i) => {
    const p = `${path}[${i}]`;
    if (typeof l !== 'string') throw new ReportValueError(p, 'type', 'must be a string');
    if (l === '') throw new ReportValueError(p, 'empty', 'must not be empty');
    const clean = replaceLoneSurrogates(l);
    if (clean.length > LABEL_MAX_UNITS) throw new ReportValueError(p, 'length', `exceeds ${LABEL_MAX_UNITS} UTF-16 units`);
    return clean;
  });
}

// -------------------------------------------------------------------------------------------------------------------- notify fields

export const NOTIFY_FIELDS_MAX_COUNT = 100; // wrapper-chosen, no SDK limit found

/**
 * Validate the extra rows of a notification (contract A38): a plain object whose values are all strings. Names follow the attribute-name rules
 * (non-empty, at most 1024 UTF-16 units) and values the attribute string cap (1024 units, empty accepted); lone surrogates are replaced. Returns
 * the entries in the object's own key order (JavaScript's own-key order: index-like names first; Android keeps it, iOS has no order). A throwing getter or Proxy trap is
 * `CodeOnlyError('bugsee.notify.invalid')`; its text is never read.
 */
export function validateNotifyFields(fields: unknown, path = 'fields'): [string, string][] {
  if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) throw new ReportValueError(path, 'type', 'must be an object of strings');
  let keys: string[];
  try {
    keys = Object.keys(fields);
  } catch {
    throw new CodeOnlyError('bugsee.notify.invalid');
  }
  if (keys.length > NOTIFY_FIELDS_MAX_COUNT) throw new ReportValueError(path, 'count', `at most ${NOTIFY_FIELDS_MAX_COUNT} fields`);
  const seen = new Set<string>();
  const out: [string, string][] = [];
  for (const k of keys) {
    const name = validateAttributeName(k, `${path}.name`);
    if (seen.has(name)) throw new ReportValueError(path, 'collision', 'two names collide after sanitising');
    seen.add(name);
    let raw: unknown;
    try {
      raw = (fields as Record<string, unknown>)[k];
    } catch {
      throw new CodeOnlyError('bugsee.notify.invalid');
    }
    if (typeof raw !== 'string') throw new ReportValueError(k, 'type', 'must be a string');
    out.push([name, validateAttributeValue(k, raw) as string]);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------------------------ attachments

export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_BYTES = 3 * 1024 * 1024;

export const ATTACHMENT_NAME_MAX_UNITS = 255;

/** The display name of an attachment: a non-empty string of at most 255 UTF-16 units, with no control character (U+0000 to U+001F, U+007F). Returned with lone surrogates replaced. */
export function validateAttachmentName(name: unknown, path = 'attachment.name'): string {
  if (typeof name !== 'string') throw new ReportValueError(path, 'type', 'name must be a string');
  const clean = replaceLoneSurrogates(name);
  if (clean === '') throw new ReportValueError(path, 'empty', 'name must not be empty');
  if (clean.length > ATTACHMENT_NAME_MAX_UNITS) throw new ReportValueError(path, 'length', `name exceeds ${ATTACHMENT_NAME_MAX_UNITS} UTF-16 units`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(clean)) throw new ReportValueError(path, 'encoding', 'name must not contain a control character');
  return clean;
}

/** Decoded size of a base64 string without decoding it. Throws on characters outside the alphabet or an impossible length. */
export function base64DecodedLength(b64: string, path = 'attachment.data'): number {
  if (typeof b64 !== 'string') throw new ReportValueError(path, 'type', 'must be a base64 string');
  const len = b64.length;
  if (len % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) throw new ReportValueError(path, 'encoding', 'must be canonical base64');
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return (len / 4) * 3 - pad;
}

/** Native refuses a longer path `invalid` (A37); the same limit is applied here so the facade and the platforms agree. */
export const ATTACHMENT_PATH_MAX_UNITS = 4096;

/**
 * Accept an absolute filesystem path, or a `file://` URL converted to one (iOS returns nil for a file:// string; Capacitor's
 * Filesystem hands out file:// URIs). Anything else (relative path, content://, http) is refused. The path is never echoed.
 */
export function normalizeAttachmentPath(input: unknown, path = 'attachment.path'): string {
  const normalized = normalizeAttachmentPathUnbounded(input, path);
  if (normalized.length > ATTACHMENT_PATH_MAX_UNITS) throw new ReportValueError(path, 'length', `at most ${ATTACHMENT_PATH_MAX_UNITS} UTF-16 units`);
  return normalized;
}

function normalizeAttachmentPathUnbounded(input: unknown, path: string): string {
  if (typeof input !== 'string' || input === '') throw new ReportValueError(path, 'type', 'must be a non-empty string');
  // A NUL byte truncates a C string natively (`/tmp/safe.txt\0../../secret` would attach /tmp/safe.txt): refused in EVERY accepted form.
  if (input.includes('\u0000')) throw new ReportValueError(path, 'path', 'invalid path');
  if (input.startsWith('/')) return replaceLoneSurrogates(input);
  // `file:/tmp/a` (one slash, RFC 8089 local form) is accepted like `file:///tmp/a`; `file:relative` is refused.
  if (/^file:\/(?!\/)/i.test(input)) return normalizeAttachmentPathUnbounded(`file://${input.slice('file:'.length)}`, path);
  if (/^file:\/\//i.test(input)) {
    // A fragment or query is not part of the path (`file:///tmp/a#frag` is /tmp/a); a literal # or ? in a name must be %23 / %3F.
    const rest = input.slice('file://'.length).replace(/[#?].*$/s, '');
    const slash = rest.indexOf('/');
    const host = slash < 0 ? rest : rest.slice(0, slash);
    if (slash < 0 || (host !== '' && host.toLowerCase() !== 'localhost')) throw new ReportValueError(path, 'path', 'file URL must be local');
    try {
      const decoded = decodeURIComponent(rest.slice(slash));
      if (decoded.includes('\u0000')) throw new ReportValueError(path, 'path', 'invalid path');
      return replaceLoneSurrogates(decoded);
    } catch (thrown) {
      if (thrown instanceof ReportValueError) throw thrown;
      throw new ReportValueError(path, 'path', 'invalid file URL');
    }
  }
  throw new ReportValueError(path, 'path', 'must be an absolute path or a local file URL');
}

/**
 * WHO CHECKS WHAT (bridge-contract A14):
 *  - DATA attachments (base64/bytes): the size is known here, so JS enforces the 3 MB limit (`describeDataAttachment`).
 *  - PATH attachments: JS cannot know a file's size. They carry `sizeUnknown: true` and are handed to native, which reads the file with a bound
 *    of 3 MB + 1 byte and rejects `bugsee.addAttachment.invalid` over 3 MB. JS does NOT size-check them and must not pretend to.
 *  - The 5-attachment count is enforced here (reserve/commit/release below) and again natively over everything the report holds.
 */
export type AttachmentDescriptor =
  | { readonly kind: 'data'; readonly data: string; readonly sizeBytes: number }
  | { readonly kind: 'path'; readonly path: string; readonly sizeUnknown: true };

/** Descriptors issued by `describe*`: `reserve` accepts only these exact objects, never a caller-built look-alike. */
const issued = new WeakSet<object>();

/** A data attachment: base64 validated, decoded size computed without decoding and checked against 3 MB. */
export function describeDataAttachment(data: unknown, path = 'attachment.data'): AttachmentDescriptor {
  const sizeBytes = base64DecodedLength(data as string, path);
  if (sizeBytes > MAX_ATTACHMENT_BYTES) throw new ReportValueError(path, 'size', `exceeds ${MAX_ATTACHMENT_BYTES} bytes`);
  const d: AttachmentDescriptor = Object.freeze({ kind: 'data', data: data as string, sizeBytes });
  issued.add(d);
  return d;
}

/** A path attachment: normalised path, explicitly `sizeUnknown` (native checks the size). */
export function describePathAttachment(input: unknown, path = 'attachment.path'): AttachmentDescriptor {
  const d: AttachmentDescriptor = Object.freeze({ kind: 'path', path: normalizeAttachmentPath(input, path), sizeUnknown: true as const });
  issued.add(d);
  return d;
}

export interface AttachmentTicket {
  readonly id: number;
  /** True for a path attachment: native performs the size check. */
  readonly nativeChecksSize: boolean;
}

/**
 * Per-report budget for attachments the wrapper adds. `reserve` takes a slot BEFORE the async native add (so concurrent adds cannot
 * exceed MAX_ATTACHMENTS: the count is committed + reserved), `commit` makes it permanent once native accepted, `release` gives it
 * back when native refused (null/nil) or failed. A ticket settles once; settling it again, or after `reset`, is a no-op.
 */
export class AttachmentBudget {
  private committed = 0;
  private readonly reserved = new Set<number>();
  private nextId = 1;
  private epoch = 0;
  private readonly epochOf = new Map<number, number>();
  private readonly descOf = new Map<number, object>();
  /** descriptor -> epoch in which it holds a slot (reserved or committed): one attachment = one slot. */
  private readonly holding = new WeakMap<object, number>();

  /** Committed plus reserved slots. */
  get count(): number {
    return this.committed + this.reserved.size;
  }

  reserve(source: AttachmentDescriptor, path = 'attachment'): AttachmentTicket {
    // Never trust the caller's object: only descriptors issued (and frozen) by describeDataAttachment / describePathAttachment count.
    // A hand-built `{ kind: 'data', sizeBytes: 1 }` for a huge payload, or a path without sizeUnknown, is refused.
    if (source === null || typeof source !== 'object' || !issued.has(source)) throw new ReportValueError(path, 'type', 'unknown attachment source');
    if (this.holding.get(source) === this.epoch) throw new ReportValueError(path, 'type', 'this attachment already holds a slot');
    if (this.count >= MAX_ATTACHMENTS) throw new ReportValueError(path, 'count', `a report holds at most ${MAX_ATTACHMENTS} attachments`);
    const id = this.nextId++;
    this.reserved.add(id);
    this.epochOf.set(id, this.epoch);
    this.descOf.set(id, source);
    this.holding.set(source, this.epoch);
    return { id, nativeChecksSize: source.kind === 'path' };
  }

  /** Native accepted the attachment. Returns false if the ticket was already settled or came before a `reset`. */
  commit(ticket: AttachmentTicket): boolean {
    if (!this.settle(ticket)) return false;
    this.committed++;
    return true;
  }

  /** Native refused or failed: give the slot back. Returns false if already settled. */
  release(ticket: AttachmentTicket): boolean {
    const desc = ticket ? this.descOf.get(ticket.id) : undefined;
    if (!this.settle(ticket)) return false;
    if (desc) this.holding.delete(desc); // the descriptor may be added again later
    return true;
  }

  /** A cleared report holds none; outstanding tickets become inert. */
  reset(): void {
    this.committed = 0;
    this.reserved.clear();
    this.epochOf.clear();
    this.descOf.clear();
    this.epoch++;
  }

  private settle(ticket: AttachmentTicket): boolean {
    if (!ticket || !this.reserved.has(ticket.id) || this.epochOf.get(ticket.id) !== this.epoch) return false;
    this.reserved.delete(ticket.id);
    this.epochOf.delete(ticket.id);
    this.descOf.delete(ticket.id);
    return true;
  }
}

// ---------------------------------------------------------------------------------------------------------------------- user id

export type UserIdAction = { readonly action: 'clear' } | { readonly action: 'set'; readonly value: string };

/** Before crossing: null, undefined and '' all mean "clear"; both platforms then see the same call. */
export function normalizeUserId(value: unknown, path = 'userIdentifier'): UserIdAction {
  if (value === null || value === undefined || value === '') return { action: 'clear' };
  if (typeof value !== 'string') throw new ReportValueError(path, 'type', 'must be a string or null');
  return { action: 'set', value: replaceLoneSurrogates(value) };
}

/** After reading back: null, undefined and '' all mean "no identifier" on both platforms. */
export function readUserId(raw: unknown, path = 'userIdentifier'): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') throw new ReportValueError(path, 'type', 'native returned a non-string');
  return raw;
}
