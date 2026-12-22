import { describe, expect, it } from 'vitest';
import { CodeOnlyError } from '../../src/privacy/safety';
import {
  ATTACHMENT_NAME_MAX_UNITS,
  ATTRIBUTE_MAX_STRING_UNITS,
  ATTRIBUTE_SAFE_ASCII_CHARS,
  AttachmentBudget,
  describeDataAttachment,
  describePathAttachment,
  INT64_BOUND_DECIMAL,
  LABELS_MAX_COUNT,
  LABEL_MAX_UNITS,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  ReportValueError,
  SEVERITY_MAX,
  SEVERITY_MIN,
  attributeStringBand,
  base64DecodedLength,
  compareAttributeReadback,
  normalizeAttachmentPath,
  normalizeUserId,
  readSeverity,
  readUserId,
  validateAttachmentName,
  validateAttributeName,
  validateAttributeValue,
  validateAttributes,
  validateLabels,
  validateSeverity,
} from '../../src/privacy';

function failure(fn: () => unknown): ReportValueError {
  try {
    fn();
  } catch (thrown) {
    expect(thrown).toBeInstanceOf(ReportValueError);
    return thrown as ReportValueError;
  }
  throw new Error('expected a ReportValueError');
}

describe('attribute numbers', () => {
  it('the printed bound is the exact decimal of 2^63, derived from BigInt', () => {
    expect(INT64_BOUND_DECIMAL).toBe('9223372036854775808');
    expect(INT64_BOUND_DECIMAL).toBe((2n ** 63n).toString());
    // what ordinary conversion would have printed
    expect(String(2 ** 63)).toBe('9223372036854776000');
    expect(INT64_BOUND_DECIMAL).not.toBe(String(2 ** 63));
  });
  it.each([NaN, Infinity, -Infinity])('rejects non-finite %s before crossing', (v) => {
    const e = failure(() => validateAttributeValue('n', v));
    expect(e.reason).toBe('non-finite');
    expect(e.path).toBe('n');
  });
  it.each([2 ** 63, -(2 ** 63), 9223372036854775807, 1e19, -1e19, 1e300, Number.MAX_VALUE, 2 ** 64])('rejects |v| >= 2^63 (%s)', (v) => {
    const e = failure(() => validateAttributeValue('big', v));
    expect(e.reason).toBe('range');
  });
  it.each([0, -0, 1, -1, 0.1, 1e-300, 2 ** 53, 2 ** 62, 9223372036854774784, -9223372036854774784, 3.4e38 / 1e30])('accepts %s', (v) => {
    expect(validateAttributeValue('n', v)).toBe(v);
  });
  it('9223372036854774784 (the largest double below 2^63) is accepted and the next double up is not', () => {
    const below = 9223372036854774784;
    expect(below < 2 ** 63).toBe(true);
    expect(() => validateAttributeValue('n', below)).not.toThrow();
    expect(() => validateAttributeValue('n', 2 ** 63)).toThrow(ReportValueError);
  });
  it('NEVER echoes the value: the message names the path and the exact bound only', () => {
    for (const v of [1e19, 2 ** 63, 9223372036854775807, 1e300, NaN]) {
      const msg = failure(() => validateAttributeValue('score', v)).message;
      expect(msg).toContain('score');
      expect(msg).not.toContain(String(v));
      expect(msg).not.toContain('10000000000000000000');
      expect(msg).not.toContain('9223372036854776000');
      expect(msg).not.toContain('1e+');
    }
    expect(failure(() => validateAttributeValue('score', 1e19)).message).toContain(INT64_BOUND_DECIMAL);
  });
});

describe('attribute strings and other types', () => {
  it('accepts a string up to 1024 UTF-16 units and rejects 1025', () => {
    expect(validateAttributeValue('s', 'a'.repeat(ATTRIBUTE_MAX_STRING_UNITS))).toHaveLength(1024);
    const e = failure(() => validateAttributeValue('s', 'a'.repeat(1025)));
    expect(e.reason).toBe('length');
    expect(e.message).not.toContain('aaaa');
  });
  it('counts UTF-16 units, not code points: 513 emoji = 1026 units is rejected, 512 is accepted', () => {
    expect(() => validateAttributeValue('s', '\u{1F600}'.repeat(512))).not.toThrow();
    expect(() => validateAttributeValue('s', '\u{1F600}'.repeat(513))).toThrow(ReportValueError);
  });
  it('replaces lone surrogates before measuring and returns the clean string', () => {
    expect(validateAttributeValue('s', 'a\ud83d')).toBe('a�');
  });
  it('accepts booleans', () => {
    expect(validateAttributeValue('b', true)).toBe(true);
    expect(validateAttributeValue('b', false)).toBe(false);
  });
  it.each([[null], [undefined], [{}], [[]], [10n], [Symbol('s')], [() => 1], [new Set(['a'])], [new Date()]])('rejects %o (type)', (v) => {
    expect(failure(() => validateAttributeValue('t', v)).reason).toBe('type');
  });
  it('the path in an error is sanitised (an attribute NAME may be named, but safely)', () => {
    const e = failure(() => validateAttributeValue('bad\nname\ud83d', null));
    expect(e.path).toBe('bad�name�');
    expect(failure(() => validateAttributeValue('x'.repeat(500), null)).path.length).toBeLessThan(140);
  });
  it('the ~800 ASCII safe boundary: documented bands', () => {
    expect(ATTRIBUTE_SAFE_ASCII_CHARS).toBe(800);
    expect(attributeStringBand('a'.repeat(800))).toBe('safe');
    expect(attributeStringBand('a'.repeat(801))).toBe('unverified');
    expect(attributeStringBand('é')).toBe('unverified');
    expect(attributeStringBand('')).toBe('safe');
  });
});

describe('attribute names and records', () => {
  it('names must be non-empty strings within 1024 units', () => {
    expect(validateAttributeName('ok')).toBe('ok');
    expect(failure(() => validateAttributeName('')).reason).toBe('empty');
    expect(failure(() => validateAttributeName(5)).reason).toBe('type');
    expect(failure(() => validateAttributeName('n'.repeat(1025))).reason).toBe('length');
    expect(validateAttributeName('a\ud83d')).toBe('a�');
  });
  it('validates a record, naming the offending key', () => {
    expect(validateAttributes({ a: 1, b: 'x', c: true })).toEqual({ a: 1, b: 'x', c: true });
    const e = failure(() => validateAttributes({ ok: 1, secretKey: { nested: 'password' } }));
    expect(e.path).toBe('secretKey');
    expect(e.message).not.toContain('password');
    expect(failure(() => validateAttributes([1, 2])).reason).toBe('type');
    expect(failure(() => validateAttributes(null)).reason).toBe('type');
  });
  it('two names that collide after sanitising are refused', () => {
    expect(failure(() => validateAttributes({ '\ud83d': 1, '\ude00': 2 })).reason).toBe('collision');
  });
  it('a throwing getter or a throwing Proxy yields a code-only error and its message never escapes', () => {
    const getter = { ok: 1, get bad(): never { throw new Error('SECRET-from-getter'); } };
    for (const hostile of [getter, new Proxy({}, { ownKeys: () => { throw new Error('SECRET-from-proxy'); } })]) {
      let caught: unknown;
      try {
        validateAttributes(hostile);
      } catch (thrown) {
        caught = thrown;
      }
      expect(caught).toBeInstanceOf(CodeOnlyError);
      expect((caught as CodeOnlyError).message).toBe('bugsee.attributes.invalid');
    }
  });
  it('a __proto__ own key is a plain attribute name, not a prototype write', () => {
    const input = JSON.parse('{"__proto__": 1}') as Record<string, unknown>;
    const out = validateAttributes(input);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('read-back comparison', () => {
  it('strings, booleans and integers match exactly on both platforms', () => {
    for (const platform of ['android', 'ios'] as const) {
      expect(compareAttributeReadback(platform, 'x', 'x')).toEqual({ match: true, widened: false });
      expect(compareAttributeReadback(platform, true, true)).toEqual({ match: true, widened: false });
      expect(compareAttributeReadback(platform, 7, 7)).toEqual({ match: true, widened: false });
    }
  });
  it('a dropped value (null/undefined) is a mismatch', () => {
    for (const platform of ['android', 'ios'] as const) {
      expect(compareAttributeReadback(platform, 'x', null).match).toBe(false);
      expect(compareAttributeReadback(platform, 'x', undefined).match).toBe(false);
    }
  });
  it('Android float widening: 0.1 reads back as 0.10000000149011612 and matches with widened = true', () => {
    expect(compareAttributeReadback('android', 0.1, 0.10000000149011612)).toEqual({ match: true, widened: true });
    expect(Math.fround(0.1)).toBe(0.10000000149011612);
  });
  it('iOS keeps doubles: the same widened value is NOT a match there', () => {
    expect(compareAttributeReadback('ios', 0.1, 0.10000000149011612).match).toBe(false);
    expect(compareAttributeReadback('ios', 0.1, 0.1)).toEqual({ match: true, widened: false });
  });
  it('Android widening is only the float32 rounding, nothing looser', () => {
    expect(compareAttributeReadback('android', 0.1, 0.1000001).match).toBe(false);
    expect(compareAttributeReadback('android', 0.1, 0.2).match).toBe(false);
    expect(compareAttributeReadback('android', 16777217, 16777216)).toEqual({ match: true, widened: true });
  });
  it('never coerces types: true !== 1, "1" !== 1, 0 !== false', () => {
    expect(compareAttributeReadback('ios', true, 1).match).toBe(false);
    expect(compareAttributeReadback('ios', 1, '1').match).toBe(false);
    expect(compareAttributeReadback('android', 1, true).match).toBe(false);
    expect(compareAttributeReadback('android', '', 0).match).toBe(false);
  });
  it('a different string is a mismatch', () => {
    expect(compareAttributeReadback('ios', 'abcdef', 'abc').match).toBe(false);
  });
});

describe('severity', () => {
  it('the range comes from the generated enums of BOTH platforms: 1..5', () => {
    expect(SEVERITY_MIN).toBe(1);
    expect(SEVERITY_MAX).toBe(5);
  });
  it.each([1, 2, 3, 4, 5])('accepts %i', (v) => expect(validateSeverity(v)).toBe(v));
  it.each([0, 6, -1, 1.5, NaN, Infinity, '3', null, undefined, true, 10n])('rejects %s', (v) => {
    expect(() => validateSeverity(v)).toThrow(ReportValueError);
  });
  it('the error names the range, not the value', () => {
    const e = failure(() => validateSeverity(99));
    expect(e.message).toContain('1');
    expect(e.message).toContain('5');
    expect(e.message).not.toContain('99');
  });
  it('iOS 0 is "unset" (safety net for out-of-range option / report not built through initializeReport)', () => {
    expect(readSeverity('ios', 0)).toEqual({ kind: 'unset' });
  });
  it('Android has no unset state: 0 is `invalid`, never mapped to unset, and never throws', () => {
    expect(readSeverity('android', 0)).toEqual({ kind: 'invalid' });
  });
  it('a seeded default reads through on both platforms', () => {
    expect(readSeverity('ios', 3)).toEqual({ kind: 'set', value: 3 });
    expect(readSeverity('ios', 5)).toEqual({ kind: 'set', value: 5 });
    expect(readSeverity('android', 2)).toEqual({ kind: 'set', value: 2 });
  });
  it('an out-of-range or malformed read is `invalid` on either platform and NEVER throws (a bad read must not break a report read)', () => {
    for (const platform of ['ios', 'android'] as const) {
      for (const raw of [7, -3, 1.5, NaN, Infinity, null, undefined, '3', true, {}, 10n]) {
        expect(() => readSeverity(platform, raw)).not.toThrow();
        expect(readSeverity(platform, raw)).toEqual({ kind: 'invalid' });
      }
    }
  });
});

describe('labels', () => {
  it('returns a clean copy and keeps duplicates', () => {
    const input = ['a', 'a', 'b\ud83d'];
    const out = validateLabels(input);
    expect(out).toEqual(['a', 'a', 'b�']);
    expect(out).not.toBe(input);
  });
  it('an empty list is valid (it is how a replace clears)', () => {
    expect(validateLabels([])).toEqual([]);
  });
  it('rejects non-arrays, non-strings and empty labels, naming the index', () => {
    expect(failure(() => validateLabels('a')).reason).toBe('type');
    expect(failure(() => validateLabels(null)).reason).toBe('type');
    const e = failure(() => validateLabels(['ok', 5]));
    expect(e.path).toBe('labels[1]');
    expect(failure(() => validateLabels(['ok', ''])).reason).toBe('empty');
  });
  it('enforces the wrapper-chosen length and count caps', () => {
    expect(() => validateLabels(['x'.repeat(LABEL_MAX_UNITS)])).not.toThrow();
    expect(failure(() => validateLabels(['x'.repeat(LABEL_MAX_UNITS + 1)])).reason).toBe('length');
    expect(() => validateLabels(Array.from({ length: LABELS_MAX_COUNT }, (_, i) => `l${i}`))).not.toThrow();
    expect(failure(() => validateLabels(Array.from({ length: LABELS_MAX_COUNT + 1 }, (_, i) => `l${i}`))).reason).toBe('count');
  });
  it('does not echo a label in an error', () => {
    expect(failure(() => validateLabels(['x'.repeat(2000)])).message).not.toContain('xxxx');
  });
});

describe('attachments: the wrapper enforces 5 and 3 MB (design rule 9, A14)', () => {
  const data = (n: number) => describeDataAttachment(Buffer.alloc(n, 1).toString('base64'));
  const path = () => describePathAttachment('/tmp/a');

  it('the constants are the documented numbers', () => {
    expect(MAX_ATTACHMENTS).toBe(5);
    expect(MAX_ATTACHMENT_BYTES).toBe(3 * 1024 * 1024);
    expect(MAX_ATTACHMENT_BYTES).toBe(3145728);
  });
  it('DATA attachments are size-checked in JS: exactly 3 MB and empty are accepted; one byte over is not', () => {
    expect(data(0)).toMatchObject({ kind: 'data', sizeBytes: 0 });
    expect(data(MAX_ATTACHMENT_BYTES)).toMatchObject({ sizeBytes: MAX_ATTACHMENT_BYTES });
    expect(failure(() => data(MAX_ATTACHMENT_BYTES + 1)).reason).toBe('size');
    expect(failure(() => new AttachmentBudget().reserve({ kind: 'data', data: '', sizeBytes: MAX_ATTACHMENT_BYTES + 1 })).reason).toBe('type'); // forged
  });
  it('PATH attachments carry sizeUnknown and are NOT size-checked in JS (native reads the file with a bound of 3 MB + 1 byte)', () => {
    const d = describePathAttachment('file:///tmp/huge.bin');
    expect(d).toEqual({ kind: 'path', path: '/tmp/huge.bin', sizeUnknown: true });
    const t = new AttachmentBudget().reserve(d);
    expect(t.nativeChecksSize).toBe(true);
    expect(new AttachmentBudget().reserve(data(1)).nativeChecksSize).toBe(false);
  });
  it('reserve() does not trust the caller: a hand-built descriptor is refused even when it looks valid, a clone is refused, issued ones are frozen', () => {
    const b = new AttachmentBudget();
    for (const forged of [
      { kind: 'data', data: 'AAAA', sizeBytes: 3 },
      { kind: 'data', data: Buffer.alloc(MAX_ATTACHMENT_BYTES * 2).toString('base64'), sizeBytes: 1 }, // lies about its size
      { kind: 'path', path: '/tmp/a', sizeUnknown: true },
      { ...describePathAttachment('/tmp/a') },
      Object.create(describePathAttachment('/tmp/a')) as object,
      null, undefined, 5, 'x',
    ]) {
      expect(failure(() => b.reserve(forged as never)).reason).toBe('type');
    }
    expect(b.count).toBe(0);
    const issuedOne = describePathAttachment('/tmp/a');
    expect(Object.isFrozen(issuedOne)).toBe(true);
    expect(() => b.reserve(issuedOne)).not.toThrow();
    // an issued descriptor cannot be mutated into a lie
    const d = describeDataAttachment('AAAA') as { sizeBytes: number };
    expect(() => { 'use strict'; d.sizeBytes = 1; }).toThrow();
  });
  it('a path descriptor cannot be forged without sizeUnknown', () => {
    expect(failure(() => new AttachmentBudget().reserve({ kind: 'path', path: '/x' } as never)).reason).toBe('type');
    expect(failure(() => new AttachmentBudget().reserve({ kind: 'other' } as never)).reason).toBe('type');
  });
  it('count includes RESERVED slots: five concurrent reserves succeed, the sixth is refused before any native call', () => {
    const b = new AttachmentBudget();
    const tickets = Array.from({ length: 5 }, () => b.reserve(path()));
    expect(b.count).toBe(5);
    expect(failure(() => b.reserve(path())).reason).toBe('count');
    expect(failure(() => b.reserve(data(1))).reason).toBe('count');
    expect(tickets).toHaveLength(5);
  });
  it('release gives the slot back; commit keeps it; committed + reserved never exceeds 5', () => {
    const b = new AttachmentBudget();
    const t = [b.reserve(path()), b.reserve(path()), b.reserve(path()), b.reserve(path()), b.reserve(path())];
    expect(b.release(t[0]!)).toBe(true);
    expect(b.count).toBe(4);
    expect(b.commit(t[1]!)).toBe(true);
    expect(b.count).toBe(4);
    const again = b.reserve(path());
    expect(b.count).toBe(5);
    expect(() => b.reserve(path())).toThrow(ReportValueError);
    b.commit(again);
    for (const x of [t[2]!, t[3]!, t[4]!]) b.release(x);
    expect(b.count).toBe(2);
  });
  it('the SAME frozen descriptor cannot be reserved twice (one attachment = one slot), until it is released', () => {
    const b = new AttachmentBudget();
    const d = describePathAttachment('/tmp/a');
    const t = b.reserve(d);
    expect(failure(() => b.reserve(d)).reason).toBe('type');
    expect(b.count).toBe(1);
    b.commit(t);
    expect(failure(() => b.reserve(d)).reason).toBe('type'); // committed: still holds its slot
    expect(b.count).toBe(1);
    const e = describePathAttachment('/tmp/a'); // an equal but separately described attachment is a separate one
    expect(() => b.reserve(e)).not.toThrow();
    const u = b.reserve(describeDataAttachment('AAAA'));
    const dd = describeDataAttachment('AAAA');
    const t2 = b.reserve(dd);
    b.release(t2);
    expect(() => b.reserve(dd)).not.toThrow(); // a refused add can be tried again
    void u;
  });
  it('after reset() a descriptor may be added to the new report', () => {
    const b = new AttachmentBudget();
    const d = describePathAttachment('/tmp/a');
    b.commit(b.reserve(d));
    b.reset();
    expect(() => b.reserve(d)).not.toThrow();
  });
  it('settling a ticket twice (or releasing after commit) is a no-op that returns false', () => {
    const b = new AttachmentBudget();
    const t = b.reserve(path());
    expect(b.commit(t)).toBe(true);
    expect(b.commit(t)).toBe(false);
    expect(b.release(t)).toBe(false);
    expect(b.count).toBe(1);
    const u = b.reserve(path());
    expect(b.release(u)).toBe(true);
    expect(b.release(u)).toBe(false);
    expect(b.commit(u)).toBe(false);
    expect(b.count).toBe(1);
    expect(b.commit(undefined as never)).toBe(false);
  });
  it('a forged ticket does not commit', () => {
    const b = new AttachmentBudget();
    b.reserve(path());
    expect(b.commit({ id: 999, nativeChecksSize: false })).toBe(false);
    expect(b.count).toBe(1);
  });
  it('reset clears everything and makes outstanding tickets inert (they cannot be committed into the new report)', () => {
    const b = new AttachmentBudget();
    const old = b.reserve(path());
    b.reset();
    expect(b.count).toBe(0);
    const fresh = b.reserve(path());
    expect(b.commit(old)).toBe(false);
    expect(b.release(old)).toBe(false);
    expect(b.count).toBe(1);
    expect(b.commit(fresh)).toBe(true);
  });
  it('a refused native add (released) leaves room indefinitely', () => {
    const b = new AttachmentBudget();
    for (let i = 0; i < 20; i++) b.release(b.reserve(path()));
    expect(b.count).toBe(0);
  });
  it('size errors do not contain the size', () => {
    expect(failure(() => data(MAX_ATTACHMENT_BYTES + 12345)).message).not.toContain('3158');
    expect(failure(() => new AttachmentBudget().reserve({ kind: 'data', data: '', sizeBytes: 123456789 } as never)).message).not.toContain('123456789');
  });
  it('base64 length is computed without decoding, padding aware', () => {
    expect(base64DecodedLength('')).toBe(0);
    expect(base64DecodedLength('QQ==')).toBe(1);
    expect(base64DecodedLength('QUI=')).toBe(2);
    expect(base64DecodedLength('QUJD')).toBe(3);
    const raw = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1, 1);
    expect(base64DecodedLength(raw.toString('base64'))).toBe(MAX_ATTACHMENT_BYTES + 1);
    for (const n of [0, 1, 2, 3, 4, 5, 100, 1001]) expect(base64DecodedLength(Buffer.alloc(n, 7).toString('base64'))).toBe(n);
  });
  it('rejects non-canonical base64', () => {
    for (const bad of ['QQ=', 'Q', 'QQ==QQ==', 'QU!=', 'QUJD\n', 'QQ=A', 12 as never, null as never]) {
      expect(() => base64DecodedLength(bad)).toThrow(ReportValueError);
    }
  });
  it('a NUL byte is refused in EVERY accepted path form (absolute, file:///, file://localhost, file:/), raw or percent-encoded', () => {
    for (const bad of ['/tmp/safe.txt\u0000../../secret', '/\u0000', 'file:///tmp/a\u0000b', 'file://localhost/tmp/a\u0000b', 'file:/tmp/a\u0000b', 'file:///tmp/a%00b', 'file:/tmp/a%00b', '\u0000/tmp/a']) {
      const e = failure(() => normalizeAttachmentPath(bad));
      expect(e.reason, JSON.stringify(bad)).toBe('path');
      expect(e.message).not.toContain('safe.txt');
    }
    expect(normalizeAttachmentPath('/tmp/ok')).toBe('/tmp/ok');
  });
  it('paths: absolute and file:// accepted (decoded), everything else refused, never echoed', () => {
    expect(normalizeAttachmentPath('/data/user/0/app/files/log.txt')).toBe('/data/user/0/app/files/log.txt');
    expect(normalizeAttachmentPath('file:///var/mobile/a%20b.txt')).toBe('/var/mobile/a b.txt');
    expect(normalizeAttachmentPath('file://localhost/tmp/x')).toBe('/tmp/x');
    // decision: the one-slash local form of RFC 8089 is accepted exactly like file:///
    expect(normalizeAttachmentPath('file:/tmp/a')).toBe('/tmp/a');
    expect(normalizeAttachmentPath('file:/tmp/a%20b')).toBe('/tmp/a b');
    expect(normalizeAttachmentPath('FILE:/tmp/a')).toBe('/tmp/a');
    // a fragment / query is not part of the path; an encoded # or ? is
    expect(normalizeAttachmentPath('file:///tmp/a#frag')).toBe('/tmp/a');
    expect(normalizeAttachmentPath('file:///tmp/a?x=1#f')).toBe('/tmp/a');
    expect(normalizeAttachmentPath('file:/tmp/a%23b%3Fc')).toBe('/tmp/a#b?c');
    for (const bad of ['relative/path', 'content://media/1', 'http://x/y', '', 'file://other-host/x', 'file:tmp/a', 'file:', 'file://nopath', 'file:///a%00b', 'file:///%E0%A4%A', 5 as never, null as never]) {
      const e = failure(() => normalizeAttachmentPath(bad));
      expect(e.message).not.toContain(String(bad === '' ? '\u0000' : bad));
    }
  });
});

describe('user identifier', () => {
  it('null, undefined and the empty string all mean clear, identically', () => {
    for (const v of [null, undefined, '']) expect(normalizeUserId(v)).toEqual({ action: 'clear' });
  });
  it('a non-empty string is set verbatim (whitespace is a value), with lone surrogates repaired', () => {
    expect(normalizeUserId('u-1')).toEqual({ action: 'set', value: 'u-1' });
    expect(normalizeUserId(' ')).toEqual({ action: 'set', value: ' ' });
    expect(normalizeUserId('a\ud83d')).toEqual({ action: 'set', value: 'a�' });
  });
  it('non-strings are rejected without echoing', () => {
    for (const v of [0, false, {}, [], 5n]) expect(() => normalizeUserId(v)).toThrow(ReportValueError);
  });
  it('read-back: null, undefined and "" are "no identifier"', () => {
    for (const v of [null, undefined, '']) expect(readUserId(v)).toBeNull();
    expect(readUserId('u-1')).toBe('u-1');
    expect(readUserId(' ')).toBe(' ');
    expect(() => readUserId(5)).toThrow(ReportValueError);
  });
});

describe('attachment path length (A37)', () => {
  it('accepts 4096 units and refuses one more, in every accepted form', () => {
    const ok = '/' + 'a'.repeat(4095);
    expect(normalizeAttachmentPath(ok)).toBe(ok);
    expect(() => normalizeAttachmentPath(ok + 'a')).toThrow(ReportValueError);
    expect(() => normalizeAttachmentPath('file://' + ok + 'a')).toThrow(ReportValueError);
    expect(() => normalizeAttachmentPath('file:' + ok + 'a')).toThrow(ReportValueError);
    expect(normalizeAttachmentPath('file://' + ok)).toBe(ok);
  });
});

describe('attachment names (A37)', () => {
  it('accepts 1 to 255 units and repairs lone surrogates', () => {
    expect(validateAttachmentName('a')).toBe('a');
    expect(validateAttachmentName('x'.repeat(ATTACHMENT_NAME_MAX_UNITS))).toHaveLength(255);
    expect(validateAttachmentName('log \u00e9.txt')).toBe('log \u00e9.txt');
    expect(validateAttachmentName('a\ud800b')).toBe('a\ufffdb');
  });
  it('refuses the wrong type, empty, too long and control characters, naming the rule and never the value', () => {
    expect(failure(() => validateAttachmentName(5)).reason).toBe('type');
    expect(failure(() => validateAttachmentName('')).reason).toBe('empty');
    expect(failure(() => validateAttachmentName('x'.repeat(256))).reason).toBe('length');
    for (const bad of ['a\u0000b', 'a\nb', 'a\u007fb', '\u001f']) expect(failure(() => validateAttachmentName(bad)).reason).toBe('encoding');
    expect(failure(() => validateAttachmentName('secret\n')).message).not.toContain('secret');
  });
});
