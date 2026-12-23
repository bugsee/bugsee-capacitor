// Blackout (contract A34): stops video, screenshots, touches and the view hierarchy while a sensitive flow is on screen. Logs, network
// events, events and traces keep recording. The calls go straight to native (they do not need a launched SDK): both SDKs hold the
// state and apply it at launch. A blackout lasts until endBlackout() or stop(); a launch after the app's stop() of a launched SDK starts without one.
import { BugseeError, codeOf } from './core/index.js';
import type { BugseeWrapperBridge, DiagnosticSink } from './core/index.js';

export interface BlackoutApi {
  /**
   * Suppresses video, report screenshots, touch recording and the view hierarchy until `endBlackout()` or `stop()`. Allowed before
   * `launch()`: the first captured frame is then already blacked out. A `stop()` of a launched SDK ends the blackout (`relaunch()` is different: it asks for a wanted blackout again before the new launch), so call this
   * again after the next `launch()`; a `stop()` of an SDK that is stopped with no launch pending leaves a blackout made before launch in
   * place. If the facade has to stop the SDK itself (a retry inside `launch()` after a failed `stop()`, the clean-up of a launch that failed after the SDK
   * started, or the stop inside `relaunch()`), the next native launch asks for the blackout again first; if that fails the launch rejects. A call made while a `stop()` (or the clean-up stop of a failed launch, or the stop inside `relaunch()`) is running waits for that stop, so the stop cannot end it. Call it before `launch()`, or after
   * `launch()` resolved. On a platform without a native SDK it does nothing.
   */
  startBlackout(): Promise<void>;
  /** Resumes what `startBlackout()` suppressed. Does nothing when no blackout is on. */
  endBlackout(): Promise<void>;
  /** The state `startBlackout()` and `endBlackout()` left (an SDK `stop()` ends a blackout too). False on a platform without a native SDK. */
  isBlackout(): Promise<boolean>;
}

export interface BlackoutDeps {
  readonly bridge: () => BugseeWrapperBridge;
  /** False on a platform without a native SDK: calls do nothing and say so once. */
  readonly supported: boolean;
  readonly platform: string;
  /** The facade's stop in progress, if any (a `stop()` call, the clean-up stop of a failed launch, or the stop inside `relaunch()`): a blackout call waits for it, so JS call order is native order (a stop ends a blackout). */
  readonly barrier?: () => Promise<unknown> | undefined;
  /**
   * The facade's blackout bookkeeping: `begin` runs when a start or end call is MADE (before it waits or answers) and returns the call's
   * number, `confirmed` after native accepted it or answered a read, `failed` when the call was rejected (the facade then falls back to
   * what native last confirmed for the app, kept across the facade's own stops, unless a newer call was made; that choice is re-read whenever an older answer lands later).
   * A start or end answer older than the newest start or end answer does not change the app's choice, and an answer (or read) older than the
   * newest one confirmed does not change what native holds (a read shares the number of the latest call). `stamp` is the current call number (a read is stamped when it starts);
   * `confirmed(on, id)` does not update what native holds for a call numbered at or below the last stop that completed (that stop ended
   * its effect; a read that is given an epoch (the facade always gives one) is judged by it instead); a start or end call still records the app's choice unless the app's own stop came after it, a read never does.
   */
  readonly wanted?: {
    begin(on: boolean): number;
    stamp(): number;
    /** How many stops have completed: a read sent in an earlier epoch was sent before a stop and no longer says what native holds; one sent in the current epoch does (the newest-answer-first check still applies to it). */
    epoch?(): number;
    failed(id: number): void;
    confirmed(on: boolean, id: number, read?: boolean, epoch?: number): void;
  };
  readonly sink?: DiagnosticSink;
}

export function createBlackoutApi(deps: BlackoutDeps): BlackoutApi {
  let warned = false;
  const diag = (line: string): void => {
    try {
      deps.sink?.(`bugsee: ${line}`);
    } catch {
      // a broken sink must not break the caller
    }
  };
  const unsupported = (): void => {
    if (!warned) diag(`blackout unsupported on ${deps.platform}`);
    warned = true;
  };
  // Calls that have to wait (for a running stop, or behind an earlier call that is waiting) go to native in the order they were made. With
  // nothing running and nothing queued a call goes at once, so a start made just before `launch()` still reaches native first.
  let tail: Promise<void> = Promise.resolve();
  let queued = 0;
  const run = async <T>(op: string, call: (bridge: BugseeWrapperBridge) => Promise<T>): Promise<T> => {
    try {
      // A failed stop is its caller's business: the barrier only orders this call after it.
      const pending = deps.barrier?.();
      if (pending || queued > 0) {
        const prev = tail;
        queued += 1;
        const turn = (async (): Promise<void> => {
          await prev;
          if (pending) await pending.catch(() => undefined);
        })();
        tail = turn;
        try {
          await turn;
        } finally {
          queued -= 1;
        }
      }
      return await call(deps.bridge());
    } catch (caught) {
      const code = codeOf(caught, op);
      diag(`${op} ${code}`);
      throw new BugseeError(code);
    }
  };

  const change = async (on: boolean, op: string, call: (bridge: BugseeWrapperBridge) => Promise<unknown>): Promise<void> => {
    const id = deps.wanted?.begin(on) ?? 0;
    try {
      await run(op, call);
    } catch (caught) {
      deps.wanted?.failed(id);
      throw caught;
    }
    deps.wanted?.confirmed(on, id);
  };

  return {
    async startBlackout() {
      if (!deps.supported) return unsupported();
      await change(true, 'startBlackout', (b) => b.startBlackout({}));
    },
    async endBlackout() {
      if (!deps.supported) return unsupported();
      await change(false, 'endBlackout', (b) => b.endBlackout({}));
    },
    async isBlackout() {
      if (!deps.supported) {
        unsupported();
        return false;
      }
      const stamp = deps.wanted?.stamp() ?? 0;
      // The epoch is read when the call is SENT: a read that waited for a running stop reaches native after it, so it says what native holds now.
      let epoch: number | undefined;
      const answer = await run('isBlackout', (b) => {
        epoch = deps.wanted?.epoch?.();
        return b.isBlackout({});
      });
      // Anything but a boolean is a broken answer: false would claim capture is on when the state is unknown.
      if (typeof answer?.blackout !== 'boolean') {
        diag('isBlackout bugsee.isBlackout.failed');
        throw new BugseeError('bugsee.isBlackout.failed');
      }
      deps.wanted?.confirmed(answer.blackout, stamp, true, epoch);
      return answer.blackout;
    },
  };
}
