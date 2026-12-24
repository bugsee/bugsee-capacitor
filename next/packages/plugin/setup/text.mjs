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

// The lines of a text; a last line without a newline carries NO_EOL, so that a file that only gains or loses its final newline differs.
const NO_EOL = '\n'; // a line holds no newline, so no line can end in it already
const splitLines = (text) => {
  const lines = text.split('\n');
  const last = lines.pop();
  if (last !== '') lines.push(last + NO_EOL);
  return lines;
};
// The shortest edit script (Myers) takes memory in proportion to the square of the number of changed lines, not to the size of the file; past
// this many changed lines the whole differing middle is shown as removed and added instead.
const MAX_EDITS = 2000;

/** The edit script turning lines `a` into lines `b`, as [op, line] with op ' ', '-' or '+'; null when it needs more than MAX_EDITS changes. */
function editScript(a, b) {
  const n = a.length;
  const m = b.length;
  const off = n + m + 1;
  const v = new Int32Array(2 * off + 2);
  const trace = [];
  let found = -1;
  for (let d = 0; d <= Math.min(n + m, MAX_EDITS) && found < 0; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = d === 0 ? 0 : k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) found = d;
    }
    trace.push(v.slice(off - d, off + d + 1));
  }
  if (found < 0) return null;
  const ops = [];
  let x = n;
  let y = m;
  for (let d = found; d >= 0; d--) {
    const k = x - y;
    if (d === 0) {
      while (x > 0) { x--; y--; ops.push([' ', a[x]]); }
      break;
    }
    const prev = trace[d - 1];
    const at = (kk) => prev[kk + d - 1];
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const prevX = at(down ? k + 1 : k - 1);
    const midX = down ? prevX : prevX + 1;
    while (x > midX) { x--; y--; ops.push([' ', a[x]]); }
    if (down) { y--; ops.push(['+', b[y]]); } else { x--; ops.push(['-', a[x]]); }
  }
  return ops.reverse();
}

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
  const middle = editScript(ma, mb) ?? [...ma.map((l) => ['-', l]), ...mb.map((l) => ['+', l])];
  const ops = [];
  for (let i = 0; i < head; i++) ops.push([' ', a[i]]);
  for (const op of middle) ops.push(op);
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
    for (const [op, line] of slice) {
      out.push(op + (line.endsWith(NO_EOL) ? line.slice(0, -NO_EOL.length) : line));
      if (line.endsWith(NO_EOL)) out.push('\\ No newline at end of file');
    }
  }
  return out.join('\n') + '\n';
}
