// In-memory BugseeWrapperBridge for tests. Records every call in order; events are emitted by hand.
import type { BugseeWrapperBridge, DataRequestPayload, LifecycleEventPayload, ListenerHandle } from '../../src/core/bridge';
import type { Safety } from '../../src/core/deps';

export interface Call {
  method: string;
  args: unknown;
}

export interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (r: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export class MockBridge {
  calls: Call[] = [];
  /** Value channelNow resolves with; a function can return a promise to control latency. */
  clock: number | (() => number | Promise<{ ms: number }> | { ms: number }) = 1_000_000;
  /** method -> thrown/rejected value (e.g. a hostile native error with text). */
  rejects: Record<string, unknown> = {};
  /** method -> throw synchronously instead of returning a promise. */
  throws: Record<string, unknown> = {};
  /** method -> a promise its call waits for before resolving. */
  holds: Record<string, Promise<void>> = {};
  /** methods that never resolve. */
  hangs = new Set<string>();
  listeners: Record<string, Array<(e: never) => void>> = { lifecycle: [], dataRequest: [], pageChanged: [], reportHandler: [] };
  removed = 0;
  addListenerError: unknown;
  /** Fails addListener for the named events only (others register normally). */
  addListenerErrorFor: Record<string, unknown> = {};
  /** Each addListener call takes the next gate (if any) and resolves only when it is released. */
  gates: Array<Deferred<void>> = [];
  /** When set, every handle.remove() resolves only once this gate is released (counted when it completes). */
  removeGate: Deferred<void> | undefined;
  /** What getStatus answers; a function can return a promise to control timing. */
  /** The page generation getStatus answers with (A21). */
  nativePage: unknown = 1;
  nativeStatus: string | (() => string | Promise<{ status: string }>) = 'unknown';

  /** What the data getters answer. */
  userIdentifier: string | null = null;
  attributeJson: string | null = null;
  allAttributesJson = '{}';
  /** What isBlackout answers (any value, so a test can send a malformed answer). */
  blackoutAnswer: unknown = false;
  /** What createReport and readReport answer (A37). */
  createdHandle: unknown = 'cr-1';
  /** What startTransaction and startChildSpan answer (A40). */
  spanAnswer: unknown = { handle: 'sp-1', spanId: 's1', traceId: 't1', sampled: true };
  reportJson: unknown = '{"summary":null,"description":null,"severity":null,"labels":[],"attributes":{},"attachmentNames":[],"videoIncluded":true}';
  /** What the launch-option getters answer (A42). */
  launchOptionsJson = '{}';
  hostLaunchOptionsJson = '{}';
  /** What native answers for the build token fingerprint ('' = none recorded). */
  buildTokenFingerprint = '';
  /** What the appearance calls answer (A49). */
  setAppearanceAnswer: unknown = '[]';
  appearanceJson = '{}';

  private answer(method: string, args: unknown, value: unknown): Promise<unknown> {
    this.calls.push({ method, args });
    if (method in this.throws) throw this.throws[method];
    if (method in this.rejects) return Promise.reject(this.rejects[method]);
    return Promise.resolve(value);
  }

  readonly bridge: BugseeWrapperBridge;

  constructor() {
    const rec = (method: string) => (args: unknown) => {
      this.calls.push({ method, args });
      if (method in this.throws) throw this.throws[method];
      if (this.hangs.has(method)) return new Promise<never>(() => undefined);
      if (method in this.holds) return (this.holds[method] as Promise<void>).then(() => ({}));
      if (method in this.rejects) return Promise.reject(this.rejects[method]);
      return Promise.resolve({});
    };
    const b = {
      setWrapperInfo: rec('setWrapperInfo'),
      launch: rec('launch'),
      stop: rec('stop'),
      deleteCollectedDataOnDevice: rec('deleteCollectedDataOnDevice'),
      captureViewHierarchy: rec('captureViewHierarchy'),
      setUserIdentifier: rec('setUserIdentifier'),
      clearUserIdentifier: rec('clearUserIdentifier'),
      setAttribute: rec('setAttribute'),
      clearAttribute: rec('clearAttribute'),
      clearAllAttributes: rec('clearAllAttributes'),
      event: rec('event'),
      logException: rec('logException'),
      logUnhandledException: rec('logUnhandledException'),
      testNativeCrash: rec('testNativeCrash'),
      upload: rec('upload'),
      showReportDialog: rec('showReportDialog'),
      notify: rec('notify'),
      updateReport: rec('updateReport'),
      addAttachment: rec('addAttachment'),
      uploadReport: rec('uploadReport'),
      discardReport: rec('discardReport'),
      createReport: (args: unknown) => this.answer('createReport', args, { handle: this.createdHandle }),
      readReport: (args: unknown) => this.answer('readReport', args, { json: this.reportJson }),
      updateSpan: rec('updateSpan'),
      finishSpan: rec('finishSpan'),
      startTransaction: (args: unknown) => this.answer('startTransaction', args, this.spanAnswer),
      startChildSpan: (args: unknown) => this.answer('startChildSpan', args, this.spanAnswer),
      trace: rec('trace'),
      startBlackout: rec('startBlackout'),
      endBlackout: rec('endBlackout'),
      isBlackout: (args: unknown) => this.answer('isBlackout', args, { blackout: this.blackoutAnswer }),
      getUserIdentifier: (args: unknown) => this.answer('getUserIdentifier', args, { identifier: this.userIdentifier }),
      getAttribute: (args: unknown) => this.answer('getAttribute', args, { json: this.attributeJson }),
      getAllAttributes: (args: unknown) => this.answer('getAllAttributes', args, { json: this.allAttributesJson }),
      getLaunchOptions: (args: unknown) => this.answer('getLaunchOptions', args, { json: this.launchOptionsJson }),
      setAppearance: (args: unknown) => this.answer('setAppearance', args, { json: this.setAppearanceAnswer }),
      getAppearance: (args: unknown) => this.answer('getAppearance', args, { json: this.appearanceJson }),
      getHostLaunchOptions: (args: unknown) => this.answer('getHostLaunchOptions', args, { json: this.hostLaunchOptionsJson }),
      getBuildTokenFingerprint: (args: unknown) => this.answer('getBuildTokenFingerprint', args, { fingerprint: this.buildTokenFingerprint }),
      channelLog: rec('channelLog'),
      channelNetworkEvent: rec('channelNetworkEvent'),
      channelBreadcrumb: rec('channelBreadcrumb'),
      publishSecureRectangles: rec('publishSecureRectangles'),
      releaseSecureSurface: rec('releaseSecureSurface'),
      wrapperReady: rec('wrapperReady'),
      dataReply: rec('dataReply'),
      setReportHandler: rec('setReportHandler'),
      completeReportHandler: rec('completeReportHandler'),
      getStatus: (args: unknown) => {
        this.calls.push({ method: 'getStatus', args });
        if ('getStatus' in this.throws) throw this.throws['getStatus'];
        if ('getStatus' in this.rejects) return Promise.reject(this.rejects['getStatus']);
        const v = typeof this.nativeStatus === 'function' ? this.nativeStatus() : this.nativeStatus;
        return typeof v === 'string' ? Promise.resolve({ status: v, page: this.nativePage }) : v;
      },
      channelNow: (args: unknown) => {
        this.calls.push({ method: 'channelNow', args });
        if ('channelNow' in this.throws) throw this.throws['channelNow'];
        if (this.hangs.has('channelNow')) return new Promise<never>(() => undefined);
        if ('channelNow' in this.rejects) return Promise.reject(this.rejects['channelNow']);
        const c = this.clock;
        const v = typeof c === 'function' ? c() : c;
        if (typeof v === 'number') return Promise.resolve({ ms: v });
        return Promise.resolve(v);
      },
      addListener: (name: string, listener: (e: never) => void): Promise<ListenerHandle> => {
        this.calls.push({ method: 'addListener', args: name });
        if (this.addListenerError !== undefined) return Promise.reject(this.addListenerError);
        if (this.addListenerErrorFor[name] !== undefined) return Promise.reject(this.addListenerErrorFor[name]);
        const gate = this.gates.shift();
        const register = (): ListenerHandle => {
          (this.listeners[name] ??= []).push(listener);
          return {
            remove: () => {
              const done = (): void => {
                this.removed += 1;
                this.listeners[name] = (this.listeners[name] ?? []).filter((l) => l !== listener);
              };
              if (this.removeGate) return this.removeGate.promise.then(done);
              done();
              return Promise.resolve();
            },
          };
        };
        return gate ? gate.promise.then(register) : Promise.resolve(register());
      },
    };
    this.bridge = b as unknown as BugseeWrapperBridge;
  }

  named(method: string): Call[] {
    return this.calls.filter((c) => c.method === method);
  }

  emitLifecycle(payload: LifecycleEventPayload | { name: string; data?: unknown } | unknown): void {
    for (const l of [...(this.listeners['lifecycle'] ?? [])]) (l as (e: unknown) => void)(payload);
  }

  emitPageChanged(payload: unknown): void {
    for (const l of [...(this.listeners['pageChanged'] ?? [])]) (l as (e: unknown) => void)(payload);
  }

  emitReportHandler(payload: unknown): void {
    for (const l of [...(this.listeners['reportHandler'] ?? [])]) (l as (e: unknown) => void)(payload);
  }

  emitDataRequest(payload: DataRequestPayload | unknown): void {
    for (const l of [...(this.listeners['dataRequest'] ?? [])]) (l as (e: unknown) => void)(payload);
  }
}

/** Mirrors the contract's Safety: lone surrogates -> U+FFFD in keys and values, then JSON.stringify. */
export function fixLoneSurrogates(s: string): string {
  return s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�');
}

export function fakeSafety(): Safety & { calls: number } {
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return fixLoneSurrogates(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v)) out[fixLoneSurrogates(k)] = walk((v as Record<string, unknown>)[k]);
      return out;
    }
    return v;
  };
  const s = {
    calls: 0,
    toJsonText(value: unknown): string {
      s.calls += 1;
      return JSON.stringify(walk(value));
    },
  };
  return s;
}

/** Lets pending promise continuations run (no timers involved). */
export async function flushMicrotasks(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}
