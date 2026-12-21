// Filing a report from code and opening the report dialog (contract A31). Values are checked here, with the shared report-value rules,
// before anything crosses the bridge; native checks them again and answers a code only.
import { BugseeError, codeOf } from './core/index.js';
import type { BugseeWrapperBridge, DiagnosticSink } from './core/index.js';
import { replaceLoneSurrogates, toJsonText, validateLabels, validateSeverity } from './privacy/index.js';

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
}

export interface ReportDeps {
  readonly bridge: () => BugseeWrapperBridge;
  /** False on a platform without a native SDK. */
  readonly supported: boolean;
  /** True from a successful native launch until a native stop succeeds. */
  readonly active: () => boolean;
  readonly sink?: DiagnosticSink;
}

interface Checked {
  readonly severity: number | null;
  readonly labelsJson: string | null;
}

export function createReportApi(deps: ReportDeps): ReportApi {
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
  const send = async (op: string, call: (bridge: BugseeWrapperBridge) => Promise<unknown>): Promise<void> => {
    try {
      await call(deps.bridge());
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
  };
}
