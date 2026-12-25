// Filing a report from code and opening the report dialog (contract A31). Values are checked here, with the shared report-value rules,
// before anything crosses the bridge; native checks them again and answers a code only.
import { BugseeError, codeOf } from './core/index.js';
import type { BugseeWrapperBridge, DiagnosticSink } from './core/index.js';
import { replaceLoneSurrogates, toJsonText, validateLabels, validateNotifyFields, validateSeverity } from './privacy/index.js';
import { CREATED_REPORT_TTL_DEFAULT_MS, CREATED_REPORT_TTL_MAX_MS, CREATED_REPORT_TTL_MIN_MS, createHandle } from './created-report.js';
import type { CreateReportOptions, CreatedReport } from './created-report.js';

export interface UploadOptions {
  /** An integer from 1 (lowest) to 5 (blocker). Omitted: the SDK applies its default bug priority. */
  readonly severity?: number;
  /** The labels of this report. Omitted: none. */
  readonly labels?: readonly string[];
  /** `false` leaves the captured video out of this report. Default true. */
  readonly videoIncluded?: boolean;
}

export interface ReportDialogOptions {
  /** Pre-fills the summary field. */
  readonly summary?: string;
  /** Pre-fills the description field. */
  readonly description?: string;
  /** An integer from 1 to 5. Omitted: the SDK applies its default bug priority. */
  readonly severity?: number;
  readonly labels?: readonly string[];
}

export interface NotifyOptions {
  /** The message text. Omitted or null: none. */
  readonly body?: string | null;
  /** An integer from 1 (lowest) to 5 (blocker). Omitted or null: the SDK applies its default. */
  readonly severity?: number | null;
  /** Extra rows shown in the integration message: an object whose values are all strings (at most 100; names 1 to 1024 units, values up to 1024). Omitted or null: none. */
  readonly fields?: Readonly<Record<string, string>> | null;
  /** `true` asks the SDK to send this one at once instead of waiting for the batch. Default false. */
  readonly urgent?: boolean;
}

export interface ReportApi {
  /**
   * Files a report at once, without any UI, from what the SDK has captured. `summary` must be a string (empty is accepted);
   * `description` defaults to an empty string.
   *
   * Until a native launch has succeeded, and once a native stop has succeeded, it validates, then resolves and does nothing (one diagnostic). On a platform without a native
   * SDK (the browser) it validates, then does nothing. Rejects `bugsee.upload.invalid` for a bad argument and `bugsee.upload.failed`
   * when native could not hand the report to the SDK; resolving means the SDK accepted it, not that it reached the server.
   */
  upload(summary: string, description?: string, options?: UploadOptions): Promise<void>;
  /**
   * Opens the SDK's report dialog, optionally pre-filled, on the UI thread. It resolves once the dialog has been asked for, not when
   * the user closes it. Until a native launch has succeeded, once a native stop has succeeded, and on a platform without a native SDK it validates, then resolves and does
   * nothing (one diagnostic). Rejects `bugsee.showReportDialog.invalid` for a bad argument and `bugsee.showReportDialog.failed` when native could not ask the SDK (Android only).
   */
  showReportDialog(options?: ReportDialogOptions): Promise<void>;
  /**
   * Relays a short notification to the app's messaging integrations (Slack, Teams and the like) WITHOUT creating a report: no video, logs or
   * events are attached. The SDK stores it and delivers it in batches. `title` must be a string with a non-blank text; a bad `title`, `body`,
   * `severity`, `fields` or `urgent` rejects `bugsee.notify.invalid`, and `bugsee.notify.failed` means native could not hand it to the SDK
   * (Android only). Resolving means the SDK was asked, not that the notification was delivered.
   *
   * Until a native launch has succeeded, once a native stop has succeeded, and on a platform without a native SDK it validates, then resolves
   * and does nothing (one diagnostic).
   */
  notify(title: string, options?: NotifyOptions): Promise<void>;
  /**
   * Starts a report you fill in and send yourself (see `CreatedReport`). At most one is outstanding at a time: it rejects
   * `bugsee.createReport.unavailable` until the outstanding one is uploaded, discarded, expired or released (by a stop of the SDK, a page reload or the destruction of the plugin instance that created it) (and when too many were started within a
   * minute), and `bugsee.createReport.failed` when the SDK does not answer within 45 s or gives no report, or when a stop or page reload ends the request while it is still waiting. A bad option rejects `bugsee.createReport.invalid`.
   *
   * Until a native launch has succeeded, once a native stop has succeeded, and on a platform without a native SDK it validates and
   * returns an inert report that does nothing (one diagnostic). Stopping the SDK, a page reload, the destruction of the plugin instance that created it and the time to live end a live report
   * natively; its later calls reject `bugsee.<op>.stale`.
   */
  createReport(options?: CreateReportOptions): Promise<CreatedReport>;
}

export interface ReportDeps {
  readonly bridge: () => BugseeWrapperBridge;
  /** False on a platform without a native SDK. */
  readonly supported: boolean;
  /** `android`, `ios`, or anything else; read-backs of a created report depend on it (iOS has an unset severity). */
  readonly platform: string;
  /** True from a successful native launch until a native stop succeeds. */
  readonly active: () => boolean;
  readonly sink?: DiagnosticSink;
}

interface Checked {
  readonly severity: number | null;
  readonly labelsJson: string | null;
}

/**
 * How long a `createReport` waits for an earlier `upload()` or `discard()` of a handle (not awaited by the caller) to cross to native
 * (milliseconds). The crossing waits for that handle's earlier calls to be answered, so a call native never answers would hold every
 * later create; after this the create goes on without it (native then answers `unavailable` while the old report is still held).
 */
export const CLOSING_WAIT_MAX_MS = 30_000;

export function createReportApi(deps: ReportDeps): ReportApi {
  let closing: Promise<void> = Promise.resolve();
  const noop = (): void => undefined;
  const say = (line: string): void => {
    try {
      deps.sink?.(`bugsee: ${line}`);
    } catch {
      // a broken sink must not break the caller
    }
  };
  /** A rejection with a code. The diagnostic names the field, never the value (the caught error is not read). */
  const invalid = (op: string, field?: string): BugseeError => {
    if (field) say(`${op} invalid ${field}`);
    return new BugseeError(`bugsee.${op}.invalid`);
  };
  /** The fields both calls share. */
  const check = (op: string, severity: unknown, labels: unknown): Checked => {
    let level: number | null = null;
    let labelsJson: string | null = null;
    if (severity !== undefined) {
      try {
        level = validateSeverity(severity);
      } catch {
        throw invalid(op, 'severity');
      }
    }
    if (labels !== undefined) {
      try {
        labelsJson = toJsonText(validateLabels(labels));
      } catch {
        throw invalid(op, 'labels');
      }
    }
    return { severity: level, labelsJson };
  };
  const text = (op: string, value: unknown, name: string): string => {
    if (typeof value !== 'string') throw invalid(op, name);
    return replaceLoneSurrogates(value);
  };
  const record = (op: string, options: unknown): Record<string, unknown> => {
    if (options === undefined) return {};
    if (options === null || typeof options !== 'object' || Array.isArray(options)) throw invalid(op);
    return options as Record<string, unknown>;
  };
  const read = (op: string, source: Record<string, unknown>, key: string): unknown => {
    try {
      return source[key];
    } catch {
      throw invalid(op); // a throwing getter: its error is never read
    }
  };
  const skipped = (op: string): boolean => {
    if (!deps.supported) {
      say(`${op} unsupported on this platform`);
      return true;
    }
    if (!deps.active()) {
      say(`${op} skipped: not launched`);
      return true;
    }
    return false;
  };
  const send = async <T>(op: string, call: (bridge: BugseeWrapperBridge) => Promise<T>): Promise<T> => {
    try {
      return await call(deps.bridge());
    } catch (caught) {
      const code = codeOf(caught, op);
      say(`${op} ${code}`);
      throw new BugseeError(code);
    }
  };

  return {
    async upload(summary, description, options) {
      const op = 'upload';
      const o = record(op, options);
      const summaryText = text(op, summary, 'summary');
      const descriptionText = description === undefined ? '' : text(op, description, 'description');
      const checked = check(op, read(op, o, 'severity'), read(op, o, 'labels'));
      const video = read(op, o, 'videoIncluded');
      if (video !== undefined && typeof video !== 'boolean') throw invalid(op, 'videoIncluded');
      if (skipped(op)) return;
      await send(op, (b) =>
        b.upload({ summary: summaryText, description: descriptionText, severity: checked.severity, labelsJson: checked.labelsJson, videoIncluded: video !== false }),
      );
    },
    async showReportDialog(options) {
      const op = 'showReportDialog';
      const o = record(op, options);
      const summary = read(op, o, 'summary');
      const description = read(op, o, 'description');
      const summaryText = summary === undefined ? null : text(op, summary, 'summary');
      const descriptionText = description === undefined ? null : text(op, description, 'description');
      const checked = check(op, read(op, o, 'severity'), read(op, o, 'labels'));
      if (skipped(op)) return;
      await send(op, (b) =>
        b.showReportDialog({ summary: summaryText, description: descriptionText, severity: checked.severity, labelsJson: checked.labelsJson }),
      );
    },
    async notify(title, options) {
      const op = 'notify';
      const o = record(op, options);
      if (typeof title !== 'string' || title.trim() === '') throw invalid(op, 'title');
      const titleText = replaceLoneSurrogates(title);
      const body = read(op, o, 'body');
      const bodyText = body === undefined || body === null ? null : text(op, body, 'body');
      const level = read(op, o, 'severity');
      let severity: number | null = null;
      if (level !== undefined && level !== null) {
        try {
          severity = validateSeverity(level);
        } catch {
          throw invalid(op, 'severity');
        }
      }
      const rows = read(op, o, 'fields');
      let fieldsJson: string | null = null;
      if (rows !== undefined && rows !== null) {
        try {
          fieldsJson = toJsonText(Object.fromEntries(validateNotifyFields(rows)));
        } catch {
          throw invalid(op, 'fields');
        }
      }
      const urgent = read(op, o, 'urgent');
      if (urgent !== undefined && typeof urgent !== 'boolean') throw invalid(op, 'urgent');
      if (skipped(op)) return;
      await send(op, (b) => b.notify({ title: titleText, body: bodyText, severity, fieldsJson, urgent: urgent === true }));
    },
    async createReport(options) {
      const op = 'createReport';
      const o = record(op, options);
      const requested = read(op, o, 'timeToLiveMs');
      let timeToLiveMs = CREATED_REPORT_TTL_DEFAULT_MS;
      if (requested !== undefined) {
        if (typeof requested !== 'number' || !Number.isInteger(requested) || requested < CREATED_REPORT_TTL_MIN_MS || requested > CREATED_REPORT_TTL_MAX_MS) {
          throw invalid(op, 'timeToLiveMs');
        }
        timeToLiveMs = requested;
      }
      const env = {
        bridge: deps.bridge,
        platform: deps.platform,
        say,
        closing: (reached: Promise<void>): void => {
          const bounded = new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              say('createReport closing wait expired');
              resolve();
            }, CLOSING_WAIT_MAX_MS);
            void reached.then(() => {
              clearTimeout(timer);
              resolve();
            });
          });
          closing = Promise.all([closing, bounded]).then(noop);
        },
      };
      await closing; // an upload or discard that was not awaited has been made natively before this create crosses (not: has answered)
      if (skipped(op)) return createHandle(env, null); // after the wait: a stop may have succeeded meanwhile
      const answer = await send(op, (b) => b.createReport({ timeToLiveMs }));
      const handle = (answer as { handle?: unknown } | undefined)?.handle;
      if (typeof handle !== 'string' || handle === '') {
        say(`${op} bugsee.${op}.failed`);
        throw new BugseeError(`bugsee.${op}.failed`);
      }
      return createHandle(env, handle);
    },
  };
}
