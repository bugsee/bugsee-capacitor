// The app's report handler (contract A52): `Bugsee.setReportHandler(handler)`. Native asks JS, through the `reportHandler` event, to run the
// handler's `onBeforeReportCreated` and `onAfterReportCreated` on a live proxy of the report the SDK is about to upload, and waits for
// `completeReportHandler`. Native owns the deadline and the fallback: a handler that throws, rejects, never answers or cannot be reached
// makes native upload the report with its video and attachments removed (a best effort: text, attributes, screenshots, logs and events are not touched).
import { BugseeError, codeOf, errorClass } from './core/index.js';
import type { BugseeWrapperBridge, DiagnosticSink, ListenerHandle, ReportHandlerPayload } from './core/index.js';
import { createHandle } from './created-report.js';
import type { CreatedReport } from './created-report.js';

/** The kind of a report: `bug` (a user report or one filed from code), `crash` or `error`; `unknown` for a kind this wrapper does not know. */
export type ReportKind = 'bug' | 'crash' | 'error' | 'unknown';

/**
 * The live report a handler callback is given. It has the fields and the setters of a `CreatedReport` (see there for the limits and the
 * rejects), except `upload()` and `discard()`: the SDK uploads the report when the handler is done. Every call rejects
 * `bugsee.<op>.stale` once the callback has settled or its deadline has passed. `id` and `type` need no call.
 */
export interface HandlerReport extends Omit<CreatedReport, 'upload' | 'discard'> {
  readonly id: string;
  readonly type: ReportKind;
}

/**
 * Both callbacks are optional. Each may be async; the report is uploaded when it settles. If a callback throws, rejects, has not settled by the
 * deadline, or made an edit that was refused (even one it caught or did not await: it cannot know the redaction landed), the report is still uploaded, but without its captured video and without any attachment (edits already made to its text fields stay).
 */
export interface ReportHandler {
  onBeforeReportCreated?(report: HandlerReport): void | Promise<void>;
  onAfterReportCreated?(report: HandlerReport): void | Promise<void>;
}

export interface ReportHandlerApi {
  /**
   * Sets (or, with `null`, removes) the handler the SDK runs on every report before it is uploaded. Set it, and wait for the promise, before `launch()`: a handler
   * set after `launch()` misses the reports the SDK recovers at launch (until it is set they are stripped if the app set a handler in its last run, else uploaded as they are).
   *
   * Native waits for the handler at most the SDK's per-callback time less a third (20 s of the default 30 s; Android reads the
   * `configReportHandlerCallbackTimeout` option). Where the SDK does not wait for it (every report recovered after a crash on iOS, one recovered off the SDK's handler thread on Android, and a report made while
   * the process is ending) or JS cannot be reached (a page reload that has not set the handler again, no listener), the handler is NOT run and the
   * report is uploaded without its video and attachments, because a handler may be what redacts them. The same happens when a handler throws, rejects or
   * misses its deadline: the report is kept, stripped. A report whose `onBeforeReportCreated` failed is stripped again in the after phase without asking.
   *
   * The handler stays set across `stop()` and `launch()`. Rejects `bugsee.setReportHandler.invalid` unless `handler` is null or an object with a
   * function `onBeforeReportCreated` or `onAfterReportCreated`, and `bugsee.setReportHandler.failed` when native could not take it. On a platform with
   * no native SDK it validates, then resolves and does nothing (one diagnostic).
   */
  setReportHandler(handler: ReportHandler | null): Promise<void>;
}

export interface ReportHandlerDeps {
  readonly bridge: () => BugseeWrapperBridge;
  readonly supported: boolean;
  readonly platform: string;
  readonly sink?: DiagnosticSink;
}

const noop = (): void => undefined;

const PHASES = ['onBeforeReportCreated', 'onAfterReportCreated'] as const;

function kindOf(type: unknown): ReportKind {
  return type === 'bug' || type === 'crash' || type === 'error' ? type : 'unknown';
}

export function createReportHandlerApi(deps: ReportHandlerDeps): ReportHandlerApi {
  const say = (line: string): void => {
    try {
      deps.sink?.(`bugsee: ${line}`);
    } catch {
      // a broken sink must not break the caller
    }
  };
  let current: ReportHandler | null = null;
  let listening: Promise<ListenerHandle> | undefined;
  let pageListening: Promise<ListenerHandle> | undefined;
  let flags: { before: boolean; after: boolean } | null = null; // what native was last told for `current`
  // Calls cross in the order they were made: a later one never overtakes an earlier one.
  let tail: Promise<void> = Promise.resolve();

  const complete = (bridge: BugseeWrapperBridge, handle: string, failed: boolean): void => {
    try {
      bridge.completeReportHandler({ handle, failed }).catch((caught: unknown) => say(`completeReportHandler ${codeOf(caught, 'completeReportHandler')}`));
    } catch (caught) {
      say(`completeReportHandler ${errorClass(caught)}`); // a bridge that throws at once: native completes at its deadline
    }
  };

  const deliver = (event: ReportHandlerPayload): void => {
    let bridge: BugseeWrapperBridge;
    const handleId = (event as { handle?: unknown } | null | undefined)?.handle;
    if (typeof handleId !== 'string' || handleId === '') {
      say('reportHandler invalid event'); // nothing to answer: native stops waiting at its own deadline
      return;
    }
    try {
      bridge = deps.bridge();
    } catch (caught) {
      say(`reportHandler ${errorClass(caught)}`);
      return;
    }
    const handler = current;
    const phase = event.phase;
    const deadlineMs = event.deadlineMs;
    let maybeRun: ((report: HandlerReport) => void | Promise<void>) | undefined;
    try {
      const callback = handler === null || (phase !== 'before' && phase !== 'after') ? undefined : handler[PHASES[phase === 'before' ? 0 : 1]];
      maybeRun = typeof callback === 'function' ? (report) => callback.call(handler, report) : undefined;
    } catch (caught) {
      say(`reportHandler ${errorClass(caught)}`); // a throwing getter: the handler failed
      complete(bridge, handleId, true);
      return;
    }
    if (maybeRun === undefined) {
      // Native asked for a phase this handler no longer has (it was removed, or replaced by one without that function, while the offer was out):
      // nobody can say the redaction it was asked for was done, so the report is kept, stripped.
      say(phase === 'before' || phase === 'after' ? 'reportHandler no function for the phase' : 'reportHandler invalid event');
      complete(bridge, handleId, true);
      return;
    }
    const run = maybeRun; // a const: TypeScript before 5.4 does not keep a `let`'s narrowing inside the closures below
    if (typeof event.reportId !== 'string' || !(typeof deadlineMs === 'number' && Number.isFinite(deadlineMs) && deadlineMs > 0)) {
      say('reportHandler invalid event');
      complete(bridge, handleId, true);
      return;
    }
    let dead = false;
    let settled = false; // the callback has returned: calls already made are still drained, a new call is refused
    const timer = setTimeout(() => {
      dead = true;
    }, deadlineMs);
    const created = createHandle({ bridge: deps.bridge, platform: deps.platform, say, expired: () => dead || settled }, handleId);
    // Edits on a handle cross one after another, so a handler that does not await them returns before they have crossed. The report is not
    // released until every call the handler made has settled (or the deadline has passed), so none of them lands as `stale`.
    const issued: Promise<unknown>[] = [];
    let refused = false;
    const track =
      <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
      (...args: A): Promise<R> => {
        if (settled && !dead) refused = true; // an edit made after the callback returned while native still waits is dropped: it cannot be said to have landed
        const result = call(...args);
        issued.push(
          result.then(noop, (caught: unknown) => {
            if (!codeOf(caught, 'edit').endsWith('.stale')) refused = true; // a late call is not a failure; any other refusal is
          }),
        );
        return result;
      };
    const report: HandlerReport = Object.freeze({
      id: event.reportId,
      type: kindOf(event.type),
      read: track(created.read),
      setSummary: track(created.setSummary),
      setDescription: track(created.setDescription),
      setSeverity: track(created.setSeverity),
      setLabels: track(created.setLabels),
      setVideoIncluded: track(created.setVideoIncluded),
      setAttribute: track(created.setAttribute),
      removeAttribute: track(created.removeAttribute),
      clearAttributes: track(created.clearAttributes),
      addFileAttachment: track(created.addFileAttachment),
      addDataAttachment: track(created.addDataAttachment),
    });
    const drain = async (): Promise<void> => {
      for (let seen = 0; seen < issued.length; ) {
        const batch = issued.slice(seen);
        seen = issued.length;
        await Promise.all(batch);
      }
    };
    let failed = false;
    Promise.resolve()
      .then(() => run(report))
      .catch((caught: unknown) => {
        failed = true;
        say(`reportHandler.${phase} threw ${errorClass(caught)}`);
      })
      .then(() => {
        settled = true;
      })
      .then(drain)
      .then(() => {
        if (refused && !failed) {
          failed = true; // an edit the handler made was refused (caught or not): it cannot know the redaction landed
          say(`reportHandler.${phase} edit refused`);
        }
      })
      .finally(() => {
        clearTimeout(timer);
        const late = dead; // past the deadline native has already uploaded the report: nothing to answer
        dead = true;
        if (!late && refused && !failed) {
          failed = true; // read here, in the step that closes the proxy: a call refused in between still counts
          say(`reportHandler.${phase} edit refused`);
        }
        if (!late) complete(bridge, handleId, failed);
      });
  };

  // The page number native keeps can move up while this page's script is already running (a commit that follows the script's start), and then
  // native no longer takes the handler as set by the current page. The same page is still here, so it says so again.
  const resend = (): void => {
    tail = tail
      .then(() => {
        const told = flags; // read when the call runs, behind any change already queued: never an older handler's flags
        return current === null || told === null ? undefined : deps.bridge().setReportHandler(told);
      })
      .then(
        () => undefined,
        (caught: unknown) => say(`setReportHandler ${codeOf(caught, 'setReportHandler')}`),
      );
  };

  const subscribe = (): Promise<ListenerHandle> => {
    if (pageListening === undefined) {
      try {
        const page = deps.bridge().addListener('pageChanged', resend);
        pageListening = page;
        page.catch(() => {
          if (pageListening === page) pageListening = undefined;
        });
      } catch {
        // without it a handler set before a late commit is stripped until the page sets it again: the safe side
      }
    }
    if (listening === undefined) {
      const attempt = deps.bridge().addListener('reportHandler', deliver);
      listening = attempt;
      attempt.catch(() => {
        if (listening === attempt) listening = undefined; // a failed subscription can be tried again
      });
    }
    return listening;
  };

  return {
    setReportHandler(handler) {
      let before = false;
      let after = false;
      if (handler !== null) {
        let ok = false;
        try {
          ok = typeof handler === 'object' && !Array.isArray(handler);
          if (ok) {
            // both are read once, here, so a throwing getter of either rejects on every platform, web included
            before = typeof handler.onBeforeReportCreated === 'function';
            after = typeof handler.onAfterReportCreated === 'function';
            ok = before || after;
          }
        } catch {
          ok = false; // a throwing getter: its error is never read
        }
        if (!ok) {
          say('setReportHandler invalid handler');
          return Promise.reject(new BugseeError('bugsee.setReportHandler.invalid'));
        }
      }
      if (!deps.supported) {
        say('setReportHandler unsupported on this platform');
        return Promise.resolve();
      }
      const attempt = tail.then(async () => {
        const previous = current;
        try {
          if (handler !== null) await subscribe(); // before native is told: a delivery must have somewhere to go
          current = handler; // before native is told, so a delivery that follows at once finds it
          await deps.bridge().setReportHandler({ before, after });
          flags = handler === null ? null : { before, after };
        } catch (caught) {
          current = previous;
          const code = codeOf(caught, 'setReportHandler');
          say(`setReportHandler ${code}`);
          throw new BugseeError(code);
        }
      });
      tail = attempt.then(
        () => undefined,
        () => undefined,
      );
      return attempt;
    },
  };
}
