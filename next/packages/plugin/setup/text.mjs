// Small helpers shared by the setup modules: the refusal type, line endings and a unified diff for --dry-run.

/** A project that the setup does not understand, or a request it cannot honour. It carries a message for the user and writes nothing. */
export class SetupRefusal extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'SetupRefusal';
    this.reason = reason;
  }
}

export const refuse = (reason) => new SetupRefusal(reason);

/** The text of a refusal, or null when the value is anything else. */
export const refusalReason = (value) => (value instanceof SetupRefusal ? value.reason : null);

/** What kind of failure a value is (its class and a file system code), never what it says: nothing from the project is repeated. */
export const failureKind = (value) => `${value?.constructor?.name ?? 'Error'}${value?.code ? `, ${value.code}` : ''}`;

/** The line ending a file uses (LF unless it has a CRLF). */
export const eolOf = (text) => (text.includes('\r\n') ? '\r\n' : '\n');
export const withEol = (text, eol) => (eol === '\n' ? text : text.replace(/\n/g, eol));

const splitLines = (text) => {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
};

/** A unified diff of one file (`before` or `after` null: the file does not exist). Three lines of context. */
export function unifiedDiff(label, before, after) {
  if (before === after) return '';
  const a = before === null ? [] : splitLines(before);
  const b = after === null ? [] : splitLines(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const ma = a.slice(head, a.length - tail);
  const mb = b.slice(head, b.length - tail);
  // Longest common subsequence of the differing middle.
  const n = ma.length;
  const m = mb.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = ma[i] === mb[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const ops = [];
  for (let i = 0; i < head; i++) ops.push([' ', a[i]]);
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && ma[i] === mb[j]) { ops.push([' ', ma[i]]); i++; j++; }
    else if (i < n && (j === m || lcs[i + 1][j] >= lcs[i][j + 1])) { ops.push(['-', ma[i]]); i++; }
    else { ops.push(['+', mb[j]]); j++; }
  }
  for (let k = a.length - tail; k < a.length; k++) ops.push([' ', a[k]]);

  const CONTEXT = 3;
  const changed = ops.map((o, k) => (o[0] === ' ' ? -1 : k)).filter((k) => k >= 0);
  const out = [`--- ${before === null ? '/dev/null' : `a/${label}`}`, `+++ ${after === null ? '/dev/null' : `b/${label}`}`];
  let at = 0;
  while (at < changed.length) {
    let first = changed[at];
    let last = first;
    while (at + 1 < changed.length && changed[at + 1] - last <= 2 * CONTEXT) last = changed[++at];
    at++;
    const from = Math.max(0, first - CONTEXT);
    const to = Math.min(ops.length - 1, last + CONTEXT);
    const slice = ops.slice(from, to + 1);
    const oldStart = ops.slice(0, from).filter((o) => o[0] !== '+').length + 1;
    const newStart = ops.slice(0, from).filter((o) => o[0] !== '-').length + 1;
    const oldLen = slice.filter((o) => o[0] !== '+').length;
    const newLen = slice.filter((o) => o[0] !== '-').length;
    out.push(`@@ -${oldLen === 0 ? oldStart - 1 : oldStart},${oldLen} +${newLen === 0 ? newStart - 1 : newStart},${newLen} @@`);
    for (const [op, line] of slice) out.push(op + line);
  }
  return out.join('\n') + '\n';
}
