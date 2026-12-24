// A report built in code, held natively until it is uploaded, discarded or expires (contract A37). The handle validates every value
// with the shared report-value rules before anything crosses the bridge, keeps its own calls in order, owns the attachment budget, and
// rejects with a code only. Native owns the report: a handle that is gone natively (time to live, a stop of the SDK, a page reload, the destruction of the plugin instance that created it)
// answers `bugsee.<op>.stale`.
import { BugseeError, codeOf } from './core/index.js';
import type { BugseeWrapperBridge } from './core/index.js';
import {
  AttachmentBudget,
  describeDataAttachment,
  describePathAttachment,
  readSeverity,
  replaceLoneSurrogates,
  toJsonText,
  validateAttachmentName,
  validateAttributeName,
  validateAttributeValue,
  validateLabels,
  validateSeverity,
} from './privacy/index.js';
import type { AttachmentDescriptor, Platform } from './privacy/index.js';
import type { Scalar } from './data.js';

/** How long native keeps a created report: default ten minutes, between one second and one hour (milliseconds). */
export const CREATED_REPORT_TTL_DEFAULT_MS = 10 * 60 * 1000;
export const CREATED_REPORT_TTL_MIN_MS = 1000;
export const CREATED_REPORT_TTL_MAX_MS = 60 * 60 * 1000;

export interface CreateReportOptions {
  /** How long the report is kept before it is discarded, in milliseconds: an integer from 1000 (one second) to 3600000 (one hour). Default 600000. The time runs while the device is awake: a device that sleeps does not count the sleep. */
  readonly timeToLiveMs?: number;
}

/** A read of a created report at one moment. */
export interface ReportSnapshot {
  readonly summary: string | null;
  readonly description: string | null;
  /** 1 (lowest) to 5 (blocker); null when the SDK states none. */
  readonly severity: number | null;
  readonly labels: readonly string[];
  /** The attributes set on this report (not the global ones). */
  readonly attributes: Readonly<Record<string, Scalar>>;
  /** The display names of the attachments added so far. */
  readonly attachmentNames: readonly string[];
  /** Whether the captured video goes into the report when it is uploaded. */
  readonly videoIncluded: boolean;
}

export interface FileAttachmentOptions {
  /** The attachment's display name. Default: the file's own name, or `attachment` when that is not a valid name. 1 to 255 UTF-16 code units, no control characters (U+0000 to U+001F, U+007F). */
  readonly name?: string;
}

export interface DataAttachmentOptions {
  /** The attachment's display name: 1 to 255 UTF-16 code units, no control characters (U+0000 to U+001F, U+007F). */
  readonly name: string;
}

/**
 * A report made by `Bugsee.createReport()`. Fill it in, then `upload()` it or `discard()` it. At most one is outstanding at a time.
 *
 * Rejects name the bridge operation, not the handle method: `read()` is `readReport`, every setter and attribute call is
 * `updateReport`, `addFileAttachment` and `addDataAttachment` are `addAttachment`, `upload()` is `uploadReport` and `discard()` is
 * `discardReport`.
 *
 * Calls run in the order they were made. After `upload()` or `discard()` was called, and once native dropped the report (its time to
 * live passed, the SDK was stopped, the page reloaded, or on Android the plugin was destroyed), every other call rejects `bugsee.<op>.stale`; `discard()` of a report that
 * is already gone resolves. A bad argument rejects `bugsee.<op>.invalid` and changes nothing. Where there is no native SDK (the browser,
 * before a native launch succeeded, or after a native stop succeeded) the report is inert: it validates, does nothing (one diagnostic when it was made) and reads as empty.
 *
 * At most 5 attachments of 3 MB each are held (wrapper policy). A file is copied natively with a bounded read, so the limit holds for the
 * bytes actually attached; a file over the limit rejects `bugsee.addAttachment.invalid` and the report is unchanged. An empty attachment
 * is accepted by the wrapper and passed to the SDK.
 */
export interface CreatedReport {
  read(): Promise<ReportSnapshot>;
  /** `null` clears it. */
  setSummary(summary: string | null): Promise<void>;
  setDescription(description: string | null): Promise<void>;
  /** An integer from 1 (lowest) to 5 (blocker). */
  setSeverity(severity: number): Promise<void>;
  /** Replaces every label. */
  setLabels(labels: readonly string[]): Promise<void>;
  /** `false` leaves the captured video out of this report. Default true. */
  setVideoIncluded(included: boolean): Promise<void>;
  /** Sets an attribute on this report only (a string, finite number or boolean). */
  setAttribute(name: string, value: Scalar): Promise<void>;
  removeAttribute(name: string): Promise<void>;
  clearAttributes(): Promise<void>;
  /**
   * Attaches a copy of the file at an absolute path or a `file://` URL. The wrapper reads any file the app can read, whatever its location: never build
   * the path from input you do not trust (a deep link, a server response, text a user typed), which could make it send a file you did not mean to.
   */
  addFileAttachment(path: string, options?: FileAttachmentOptions): Promise<void>;
  /** Attaches base64 data (standard base64 padded to a multiple of four, at most 3 MB decoded). */
  addDataAttachment(base64: string, options: DataAttachmentOptions): Promise<void>;
  /** Hands the report to the SDK. The report is spent whatever the answer; rejects `bugsee.uploadReport.failed` when the SDK declines it (Android; the iOS SDK cannot say no) or does not answer within 45 s. */
  upload(): Promise<void>;
  /** Releases the report without sending it. Resolves when it is already gone. */
  discard(): Promise<void>;
}

export interface HandleEnv {
  readonly bridge: () => BugseeWrapperBridge;
  readonly platform: string;
  readonly say: (line: string) => void;
  /** Told, for every upload and discard, of a promise that settles once its native call has been made (not once native answered), so a following `createReport` crosses after it. */
  readonly closing?: (reached: Promise<void>) => void;
  /** True once the handle's window has closed (the report handler's deadline or completion, A52): every call then rejects `stale` here, without crossing the bridge. */
  readonly expired?: () => boolean;
}

const noop = (): void => undefined;

export function emptySnapshot(): ReportSnapshot {
  return { summary: null, description: null, severity: null, labels: [], attributes: {}, attachmentNames: [], videoIncluded: true };
}

const isScalar = (v: unknown): v is Scalar => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));

/** Reads native's snapshot text defensively: a field of the wrong shape is left at its default. Throws only when the text is not an object. */
export function parseSnapshot(platform: string, text: unknown): ReportSnapshot {
  const raw: unknown = typeof text === 'string' ? JSON.parse(text) : undefined;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new BugseeError('bugsee.readReport.failed');
  const o = raw as Record<string, unknown>;
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  // Keys are defined, not assigned: an attribute may be named `__proto__`, which a plain assignment would swallow.
  const attributes: Record<string, Scalar> = {};
  const rawAttributes = o['attributes'];
  if (rawAttributes !== null && typeof rawAttributes === 'object' && !Array.isArray(rawAttributes)) {
    for (const [k, v] of Object.entries(rawAttributes)) if (isScalar(v)) Object.defineProperty(attributes, k, { value: v, enumerable: true, writable: true, configurable: true });
  }
  const severity = readSeverity(platform as Platform, o['severity']);
  return {
    summary: str(o['summary']),
    description: str(o['description']),
    severity: severity.kind === 'set' ? severity.value : null,
    labels: strings(o['labels']),
    attributes,
    attachmentNames: strings(o['attachmentNames']),
    videoIncluded: o['videoIncluded'] !== false,
  };
}

/** The last path segment of an absolute path, or '' for none. */
function baseName(path: string): string {
  const parts = path.split('/').filter((p) => p !== '');
  return parts.length === 0 ? '' : (parts[parts.length - 1] as string);
}

/** The file's own name; a base name that is not a valid attachment name (a control character, or more than 255 UTF-16 units) falls back to a fixed one. */
function defaultName(path: string): string {
  const base = baseName(path);
  if (base === '') return base; // a path that names no file: refused as it is
  try {
    return validateAttachmentName(base);
  } catch {
    return 'attachment';
  }
}

/** A live handle (`handle` is native's id) or an inert one (`handle` null: nothing native to talk to). */
export function createHandle(env: HandleEnv, handle: string | null): CreatedReport {
  let closed = false;
  // Every native call of this report waits for the one before it, so the order the caller used is the order native sees.
  let tail: Promise<void> = Promise.resolve();
  const budget = new AttachmentBudget();

  const invalid = (op: string, field: string): BugseeError => {
    env.say(`${op} invalid ${field}`);
    return new BugseeError(`bugsee.${op}.invalid`);
  };
  const open = (op: string): void => {
    if (closed || env.expired?.() === true) {
      env.say(`${op} stale`);
      throw new BugseeError(`bugsee.${op}.stale`);
    }
  };
  const enqueue = <T>(
    op: string,
    run: (bridge: BugseeWrapperBridge, id: string) => Promise<T>,
    inert: () => T,
    reached?: () => void,
  ): Promise<T> => {
    const attempt = tail.then(async (): Promise<T> => {
      if (handle === null) {
        reached?.();
        return inert();
      }
      try {
        const call = run(env.bridge(), handle); // the native call is made here
        reached?.();
        return await call;
      } catch (caught) {
        reached?.();
        const code = codeOf(caught, op);
        if (code === `bugsee.${op}.stale`) closed = true; // native has dropped it: the handle is spent, and later calls are refused here
        env.say(`${op} ${code}`);
        throw new BugseeError(code);
      }
    });
    tail = attempt.then(noop, noop);
    return attempt;
  };
  /** A call whose answer is empty. */
  const enqueueEmpty = (op: string, run: (bridge: BugseeWrapperBridge, id: string) => Promise<unknown>, reached?: () => void): Promise<void> =>
    enqueue(op, async (b, id): Promise<void> => void (await run(b, id)), noop, reached);
  /** An empty-answer call that a later `createReport` must not overtake. */
  const closing = (op: string, run: (bridge: BugseeWrapperBridge, id: string) => Promise<unknown>): Promise<void> => {
    let reached: () => void = noop;
    env.closing?.(new Promise<void>((resolve) => (reached = resolve)));
    return enqueueEmpty(op, run, () => reached());
  };
  const patch = (fields: Record<string, unknown>): Promise<void> => {
    const op = 'updateReport';
    open(op);
    return enqueueEmpty(op, (b, id) => b.updateReport({ handle: id, json: toJsonText(fields) }));
  };
  const checked = <T>(op: string, field: string, check: () => T): T => {
    try {
      return check();
    } catch (caught) {
      if (caught instanceof BugseeError) throw caught;
      throw invalid(op, field); // a ReportValueError or a hostile value: only the field is named
    }
  };
  const nullableText = (op: string, field: string, value: unknown): string | null => {
    if (value === null) return null;
    if (typeof value !== 'string') throw invalid(op, field);
    return replaceLoneSurrogates(value);
  };
  const attach = async (op: string, source: () => { descriptor: AttachmentDescriptor; name: string }): Promise<void> => {
    const { descriptor, name } = source();
    open(op);
    const ticket = checked(op, 'attachment', () => budget.reserve(descriptor));
    try {
      await enqueueEmpty(op, (b, id) =>
        b.addAttachment({
          handle: id,
          name,
          data: descriptor.kind === 'data' ? descriptor.data : null,
          path: descriptor.kind === 'path' ? descriptor.path : null,
        }),
      );
      budget.commit(ticket);
    } catch (caught) {
      budget.release(ticket);
      throw caught;
    }
  };

  return {
    async read() {
      const op = 'readReport';
      open(op);
      return enqueue(
        op,
        async (b, id) => {
          const answer = (await b.readReport({ handle: id })) as { json?: unknown } | undefined;
          try {
            return parseSnapshot(env.platform, answer?.json);
          } catch {
            throw new BugseeError('bugsee.readReport.failed'); // unreadable text: its parse error is never read
          }
        },
        emptySnapshot,
      );
    },
    async setSummary(summary) {
      const text = nullableText('updateReport', 'summary', summary);
      return patch({ summary: text });
    },
    async setDescription(description) {
      const text = nullableText('updateReport', 'description', description);
      return patch({ description: text });
    },
    async setSeverity(severity) {
      const level = checked('updateReport', 'severity', () => validateSeverity(severity));
      return patch({ severity: level });
    },
    async setLabels(labels) {
      const list = checked('updateReport', 'labels', () => validateLabels(labels));
      return patch({ labels: list });
    },
    async setVideoIncluded(included) {
      if (typeof included !== 'boolean') throw invalid('updateReport', 'videoIncluded');
      return patch({ videoIncluded: included });
    },
    async setAttribute(name, value) {
      const op = 'updateReport';
      const clean = checked(op, 'name', () => validateAttributeName(name));
      const scalar = checked(op, 'value', () => validateAttributeValue(clean, value));
      return patch({ attributeName: clean, attributeJson: toJsonText(scalar) });
    },
    async removeAttribute(name) {
      const clean = checked('updateReport', 'name', () => validateAttributeName(name));
      return patch({ removeAttribute: clean });
    },
    async clearAttributes() {
      return patch({ clearAttributes: true });
    },
    async addFileAttachment(path, options) {
      const op = 'addAttachment';
      const o = options === undefined ? {} : options;
      if (o === null || typeof o !== 'object' || Array.isArray(o)) throw invalid(op, 'options');
      let requested: unknown;
      try {
        requested = (o as FileAttachmentOptions).name;
      } catch {
        throw invalid(op, 'options'); // a throwing getter: its error is never read
      }
      return attach(op, () => {
        const descriptor = checked(op, 'path', () => describePathAttachment(path));
        if (descriptor.kind !== 'path') throw invalid(op, 'path');
        const name = checked(op, 'name', () => validateAttachmentName(requested === undefined ? defaultName(descriptor.path) : requested));
        return { descriptor, name };
      });
    },
    async addDataAttachment(base64, options) {
      const op = 'addAttachment';
      if (options === null || typeof options !== 'object' || Array.isArray(options)) throw invalid(op, 'options');
      let requested: unknown;
      try {
        requested = options.name;
      } catch {
        throw invalid(op, 'options');
      }
      return attach(op, () => {
        const descriptor = checked(op, 'data', () => describeDataAttachment(base64));
        const name = checked(op, 'name', () => validateAttachmentName(requested));
        return { descriptor, name };
      });
    },
    async upload() {
      const op = 'uploadReport';
      open(op);
      closed = true; // before the call crosses: a second upload() or a later call is refused here, and native sees one
      await closing(op, (b, id) => b.uploadReport({ handle: id }));
    },
    async discard() {
      if (closed) return;
      closed = true;
      try {
        await closing('discardReport', (b, id) => b.discardReport({ handle: id }));
      } catch (caught) {
        // Already gone natively is the state discard asks for.
        if ((caught as BugseeError).code !== 'bugsee.discardReport.stale') throw caught;
      }
    },
  };
}
