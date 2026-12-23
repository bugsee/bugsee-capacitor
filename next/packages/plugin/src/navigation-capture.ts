// Automatic navigation breadcrumbs (contract A47). After launch, and only when the app turned it on (`setNavigationCapture`), the facade
// wraps `history.pushState` and `history.replaceState` and listens for `popstate` and `hashchange`. Each wrapper runs the original method
// FIRST (a call that throws changes nothing and records nothing, apart from a navigation nested inside it that already happened), then reads the new address from `location` and hands one navigation to
// `forward`. Restoring puts the originals back.
//
// Rules (this runs inside the application's own navigation calls):
//  * observe only: nothing here throws into the application; a failing read or forward drops that navigation only.
//  * the address is built from `location` AFTER the navigation, not from the arguments the app passed: only the path by default; the query
//    and the fragment are added only when the app asks (`includeQuery`, `includeFragment`). The origin and any credentials never appear.
//  * a navigation whose recorded address equals the previous one is not recorded: `replaceState` calls that only change the state object
//    (scroll restoration), a `popstate` and `hashchange` that report the same back step, and, by default, a change of query or fragment only.
//  * an address longer than MAX_URL_LENGTH is cut.
//  * a restore while another patch sits on top of ours leaves our wrapper in place as a pass-through (it only calls the original), the same
//    way the console capture does, so a later restore of the other patch cannot bring a dead wrapper back to life.

export type NavigationMethod = 'pushState' | 'replaceState' | 'popstate' | 'hashchange';

export interface NavigationCaptureOptions {
  /** Keep the query string (`?a=1`) in the recorded address. Default false. */
  readonly includeQuery?: boolean;
  /** Keep the fragment (`#/route`) in the recorded address. Default false. A hash-routed app needs it, or nothing is recorded. A `?query` inside the fragment is cut unless `includeQuery` is also true. */
  readonly includeFragment?: boolean;
}

export interface NavigationRecord {
  readonly from: string;
  readonly to: string;
  readonly method: NavigationMethod;
}

type Fn = (...args: unknown[]) => unknown;
export interface HistoryLike {
  pushState?: Fn;
  replaceState?: Fn;
}
export interface NavigationTargetLike {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}
export interface LocationLike {
  readonly pathname?: unknown;
  readonly search?: unknown;
  readonly hash?: unknown;
}
export interface NavigationEnv {
  readonly history?: HistoryLike;
  readonly target?: NavigationTargetLike;
  readonly location?: LocationLike;
}

/** Longest recorded address, in UTF-16 units. */
export const MAX_URL_LENGTH = 512;
export const NAVIGATION_CATEGORY = 'navigation';

/** The host's own surfaces, read when the capture is installed (a worker or a test host has none: nothing is installed). */
export function globalNavigationEnv(): NavigationEnv {
  const g = globalThis as { history?: unknown; location?: unknown; addEventListener?: unknown };
  return {
    ...(g.history && typeof g.history === 'object' ? { history: g.history as HistoryLike } : {}),
    ...(g.location && typeof g.location === 'object' ? { location: g.location as LocationLike } : {}),
    ...(typeof g.addEventListener === 'function' ? { target: g as unknown as NavigationTargetLike } : {}),
  };
}

/** The address to record, or undefined when `location` cannot be read. */
export function describeLocation(location: LocationLike | undefined, options: NavigationCaptureOptions = {}): string | undefined {
  try {
    if (!location) return undefined;
    const path = location.pathname;
    if (typeof path !== 'string') return undefined;
    let text = path;
    if (options.includeQuery === true && typeof location.search === 'string') text += location.search;
    if (options.includeFragment === true && typeof location.hash === 'string') {
      // A hash router keeps its route query inside the fragment (`#/reset?token=1`): it is left out unless includeQuery is set too.
      const hash = location.hash;
      const q = hash.indexOf('?');
      text += options.includeQuery === true || q < 0 ? hash : hash.slice(0, q);
    }
    if (text.length > MAX_URL_LENGTH) {
      let end = MAX_URL_LENGTH;
      const last = text.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end -= 1; // never cut inside a surrogate pair
      text = text.slice(0, end);
    }
    return text;
  } catch {
    return undefined;
  }
}

export interface NavigationCapture {
  /**
   * Installs the wrappers and listeners; returns the restore function (idempotent). `admit()` is asked before a navigation is forwarded:
   * false skips it (rate limit, shared filter budget). Returns a no-op restore when the host has no `history` and `location`.
   */
  install(options: NavigationCaptureOptions, forward: (record: NavigationRecord) => void, admit?: () => boolean): () => void;
}

export function createNavigationCapture(env?: () => NavigationEnv): NavigationCapture {
  return {
    install(options, forward, admit) {
      const host = (env ?? globalNavigationEnv)();
      const { history, location, target } = host;
      if (!location) return () => undefined;
      let live = true;
      let fwd: ((record: NavigationRecord) => void) | undefined = forward;
      let adm: (() => boolean) | undefined = admit;
      let last = describeLocation(location, options);
      const note = (method: NavigationMethod, at?: string): void => {
        try {
          if (!live) return;
          const to = at ?? describeLocation(location, options);
          if (to === undefined || to === last) return;
          const from = last ?? to;
          last = to;
          if (adm && !adm()) return;
          fwd?.({ from, to, method });
        } catch {
          // observe only
        }
      };
      // How many of our wrappers are running at once (a router's own `pushState` that calls `replaceState` inside it, through the patched
      // `history`): only the outermost one reports, under its own method name, after everything ran. An inner navigation is held in `deferred`
      // and reported only if the outer call throws (it did happen).
      let depth = 0;
      let deferred: { readonly method: NavigationMethod; readonly to: string } | undefined;
      // A nested navigation is remembered with the address it produced, and only when it changed the address (a nested call that leaves it as it was
      // does not take the attribution over).
      const defer = (method: NavigationMethod): void => {
        try {
          const to = describeLocation(location, options);
          if (to !== undefined && to !== (deferred?.to ?? last)) deferred = { method, to };
        } catch {
          // observe only
        }
      };
      const restores: Array<() => void> = [];
      if (history) {
        for (const method of ['pushState', 'replaceState'] as const) {
          let original: Fn | undefined;
          let own = false;
          try {
            const read = history[method];
            if (typeof read !== 'function') continue;
            original = read;
            own = Object.prototype.hasOwnProperty.call(history, method);
          } catch {
            continue; // a hostile accessor: leave this method alone
          }
          const call = original;
          let running = false;
          const wrapper = function (this: unknown, ...args: unknown[]): unknown {
            // A method inherited from History.prototype is looked up live, so a script that patches the prototype after install is not skipped.
            // Not when this wrapper is already running (another script's patch saved it and calls it back): that would loop, so the saved original is used.
            let callee: Fn = call;
            if (live && !own && !running) {
              try {
                const inherited = (Object.getPrototypeOf(history) as HistoryLike | null)?.[method];
                if (typeof inherited === 'function' && inherited !== wrapper) callee = inherited;
              } catch {
                // keep the saved original
              }
            }
            const wasRunning = running;
            running = true;
            depth += 1;
            let result: unknown;
            let ok = false;
            try {
              result = callee.apply(this, args);
              ok = true;
            } finally {
              // the app's navigation first; a throw leaves everything untouched (apart from an inner navigation that already happened)
              running = wasRunning;
              depth -= 1;
              if (!ok && depth === 0) {
                const inner = deferred;
                deferred = undefined;
                if (inner) note(inner.method, inner.to);
              }
            }
            if (depth > 0) {
              defer(method);
              return result;
            }
            deferred = undefined;
            note(method);
            return result;
          };
          try {
            history[method] = wrapper;
          } catch {
            continue; // a frozen history: nothing to restore
          }
          restores.push(() => {
            try {
              if (history[method] !== wrapper) return;
              // In a browser the methods live on History.prototype: take our own property away instead of leaving a copy of the original on the instance.
              if (own) history[method] = call;
              else delete history[method];
            } catch {
              // left in place; `live` is false, so it only calls the original
            }
          });
        }
      }
      if (target) {
        for (const type of ['popstate', 'hashchange'] as const) {
          // A router can dispatch `popstate` synchronously from inside its own `pushState`: that is part of the outer call, which reports it.
          const listener = (): void => {
            if (depth > 0) defer(type);
            else note(type);
          };
          try {
            target.addEventListener(type, listener);
            restores.push(() => {
              try {
                target.removeEventListener(type, listener);
              } catch {
                // nothing to do
              }
            });
          } catch {
            // no listener for this event
          }
        }
      }
      return () => {
        live = false;
        fwd = undefined; // a wrapper left behind as a pass-through keeps nothing alive
        adm = undefined;
        for (const restore of restores.splice(0)) restore();
      };
    },
  };
}
