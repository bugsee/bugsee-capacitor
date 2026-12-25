package com.bugsee.capacitor;

import android.content.Context;

import com.bugsee.library.contracts.common.Callback1;
import com.bugsee.library.contracts.options.IssueSeverity;
import com.bugsee.library.contracts.internal.BugseeWrapperChannel;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.Serializable;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * The operations behind the Capacitor plugin methods, free of Capacitor types so that JVM tests
 * can drive them with raw payloads. Every method validates its input and reports a code-only
 * {@link Outcome}; nothing from an exception or from a user value is carried out.
 */
final class BridgeOps {
    /**
     * The SDK call prepared on the caller's thread and run later on a lane. Not {@code java.util.function.Supplier}: that interface is
     * API 24 and the plugin's minimum is 22.
     */
    interface LaneWork {
        Outcome run();
    }

    /** The SDK lifecycle entry points, as a seam. */
    interface SdkPort {
        void launch(Context context, String token, Map<String, Serializable> options, Callback1<Boolean> done);

        void stop(Runnable done);

        /** The SDK must be stopped first; it answers false (and deletes nothing) otherwise. */
        void deleteCollectedData(boolean includingIntermediate, boolean includingBundles, Callback1<Boolean> done);

        // The data calls (A29). Synchronous, called on the plugin thread; any exception is a failure.
        void setUserIdentifier(String identifier);

        String getUserIdentifier();

        void clearUserIdentifier();

        void setAttribute(String name, Serializable value);

        Object getAttribute(String name);

        Map<String, ?> getAllAttributes();

        void clearAttribute(String name);

        void clearAllAttributes();

        void event(String name, HashMap<String, Object> params);

        void trace(String name, Object value);

        // Blackout (A34). Synchronous, called on the plugin thread; honoured before launch by the SDK; any exception is a failure.
        void startBlackout();

        void endBlackout();

        boolean isBlackout();

        /** The SDK's public view-hierarchy trigger (A41). Synchronous, called on the plugin thread; the SDK does nothing when it is not running (by its documentation; not verified on a device). Any exception is a failure. */
        void captureViewHierarchy();

        // The report colors (A49). Synchronous, called on the plugin thread; any exception is a failure. {@code key} is a ReportAppearance constant, {@code argb} a packed color.
        void setReportColor(String key, int argb);

        /** The packed ARGB color the SDK holds for {@code key}, or null for none. */
        Integer getReportColor(String key);

        // The launch-option reads (A42). Synchronous, called on the plugin thread; any exception is a failure; a null answer is a failure for getLaunchOptions only (getHostLaunchOptions reads it as the empty object).
        /** The options in effect: the SDK's defaults with the host's merged over them. */
        Map<String, ?> getLaunchOptions();

        /** Only the options the app passed. */
        Map<String, ?> getHostLaunchOptions();

        // The error calls (A30). Synchronous, called on the handled or unhandled lane thread (see ExceptionLanes); any exception is a failure.
        void logException(Throwable throwable);

        void logException(Throwable throwable, String domain, int skipFrames);

        void logUnhandledException(Throwable throwable);

        /** Crashes the process on success. */
        void testCrash();

        // The report calls (A31). Any exception is a failure. A null severity or label list is the SDK's default.
        /** Files a report with no UI; called on the plugin thread. */
        void upload(String summary, String description, IssueSeverity severity, List<String> labels, boolean videoIncluded);

        /** Opens the dialog; called on the main thread. A null summary or description is passed on as null (iOS sends an empty string, A31). */
        void showReportDialog(String summary, String description, IssueSeverity severity, ArrayList<String> labels);

        // The notification relay (A38). Any exception is a failure. A null body, severity or field map is the SDK's default.
        /** Queues a notification for the messaging integrations; called on the plugin thread. */
        void notify(String title, String body, IssueSeverity severity, Map<String, String> fields, boolean urgent);

        // Created reports (A37).
        /** Asks the SDK for a report; the listener may answer on any thread, once, or never. */
        void createReport(com.bugsee.library.contracts.reporting.ReportCreationListener listener);

        /** Hands the report to the SDK; {@code done} gets whether it took it. */
        void uploadReport(com.bugsee.library.contracts.reporting.Report report, Callback1<Boolean> done);

        // Performance spans (A40). Synchronous, called on the plugin thread; any exception is a failure; null means the SDK gave no span.
        com.bugsee.library.contracts.performance.Transaction startTransaction(String name, String operation, Map<String, Object> attributes);
    }

    interface Done {
        void done(Outcome outcome);
    }

    /** Delayed tasks, as a seam so deadlines are testable without waiting. */
    interface Scheduler {
        /** Runs {@code task} once after {@code delayMs}; the returned runnable cancels it. */
        Runnable schedule(Runnable task, long delayMs);
    }

    /** A17: {@code stop} rejects {@code failed} when the SDK has not completed within this time. */
    static final long STOP_DEADLINE_MS = 10_000L;

    private final WrapperRuntime runtime;
    private final ChannelBridge channel;
    private final SdkPort sdk;
    /**
     * The main looper. The test crash runs there outside any catch, so the SDK's throw reaches the thread's uncaught handler (A30);
     * the report dialog is shown from there (A31).
     */
    private final Executor uncaught;
    private final Scheduler scheduler;
    /** Where handled and unhandled error reports run (see {@link ExceptionLanes}); a seam for the harness. */
    private volatile Executor handledLane = ExceptionLanes.HANDLED;
    private volatile Executor unhandledLane = ExceptionLanes.UNHANDLED;
    /** Set by the plugin's destroy: this instance's later error calls are refused (answered {@code failed}). */
    private final java.util.concurrent.atomic.AtomicBoolean errorLanesClosed = new java.util.concurrent.atomic.AtomicBoolean();
    private final CreatedReportBridge reports;
    private final SpanBridge spans;
    /** Where the development endpoint comes from (A44); a seam for the harness. */
    interface EndpointSource {
        String endpoint(Context context) throws DebugEndpoint.Invalid, DebugEndpoint.Unreadable;
    }

    volatile EndpointSource endpointSource = DebugEndpoint::configured;

    /** Where the build token fingerprint comes from (A48); a seam for the harness. */
    interface FingerprintSource {
        String fingerprint(Context context);
    }

    volatile FingerprintSource fingerprintSource = BuildTokenFingerprint::recorded;

    BridgeOps(final WrapperRuntime runtime, final ChannelBridge channel, final SdkPort sdk) {
        this(runtime, channel, sdk, DeadlineThread.INSTANCE, new MainLooperExecutor());
    }

    BridgeOps(final WrapperRuntime runtime, final ChannelBridge channel, final SdkPort sdk, final Executor uncaught) {
        this(runtime, channel, sdk, DeadlineThread.INSTANCE, uncaught);
    }

    BridgeOps(final WrapperRuntime runtime, final ChannelBridge channel, final SdkPort sdk, final Scheduler scheduler) {
        this(runtime, channel, sdk, scheduler, new MainLooperExecutor());
    }

    BridgeOps(final WrapperRuntime runtime, final ChannelBridge channel, final SdkPort sdk, final Scheduler scheduler,
            final Executor uncaught) {
        this.runtime = runtime;
        this.channel = channel;
        this.sdk = sdk;
        this.scheduler = scheduler;
        this.uncaught = uncaught;
        this.reports = new CreatedReportBridge(runtime.createdReports, sdk, scheduler, runtime.reportHandlers);
        runtime.reportHandlers.setOptionSeconds(this::handlerTimeoutSeconds);
        this.spans = new SpanBridge(runtime.spans, sdk);
    }

    /** The lane for {@code logException}, as this instance may use it. */
    Executor handledLane() {
        return gate(handledLane);
    }

    /** The lane for {@code logUnhandledException}, as this instance may use it. */
    Executor unhandledLane() {
        return gate(unhandledLane);
    }

    private Executor gate(final Executor lane) {
        return task -> {
            if (errorLanesClosed.get()) {
                throw new java.util.concurrent.RejectedExecutionException();
            }
            lane.execute(task);
        };
    }

    /** Replaces both error lanes (the harness runs them inline or on its own threads). */
    void useErrorLanes(final Executor handled, final Executor unhandled) {
        this.handledLane = handled;
        this.unhandledLane = unhandled;
    }

    /**
     * Plugin destroy: this instance sends no more calls to the process-wide error lanes (a later one is refused and its caller answers
     * {@code failed}). Reports it already queued are still filed and answered: the SDK outlives the plugin and the report is still true.
     * Safe to call twice.
     */
    void closeErrorLanes() {
        errorLanesClosed.set(true);
    }

    /** The span operations (A40). */
    SpanBridge spans() {
        return spans;
    }

    /** The created-report operations (A37). */
    CreatedReportBridge reports() {
        return reports;
    }

    /** Posts to the main looper; the Handler is made on first use. */
    static final class MainLooperExecutor implements Executor {
        @Override
        public void execute(final Runnable task) {
            if (!new android.os.Handler(android.os.Looper.getMainLooper()).post(task)) {
                // A quitting looper drops the task: refuse, so the caller answers `failed` instead of never answering.
                throw new java.util.concurrent.RejectedExecutionException();
            }
        }
    }

    /** One shared daemon thread for deadlines; it never keeps the process alive. */
    private static final class DeadlineThread implements Scheduler {
        static final DeadlineThread INSTANCE = new DeadlineThread();

        private final java.util.concurrent.ScheduledExecutorService executor =
                java.util.concurrent.Executors.newSingleThreadScheduledExecutor(r -> {
                    final Thread thread = new Thread(r, "bugsee-capacitor-deadline");
                    thread.setDaemon(true);
                    return thread;
                });

        @Override
        public Runnable schedule(final Runnable task, final long delayMs) {
            final java.util.concurrent.ScheduledFuture<?> future =
                    executor.schedule(task, delayMs, java.util.concurrent.TimeUnit.MILLISECONDS);
            return () -> future.cancel(false);
        }
    }

    ChannelBridge channel() {
        return channel;
    }

    // ---- identity -----------------------------------------------------------------------------

    Outcome setWrapperInfo(final Object json) {
        final JSONObject o = PayloadJson.parseObject(json);
        if (o == null) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final Map<String, String> context = new LinkedHashMap<>();
        final Object rawContext = o.opt("context");
        if (rawContext instanceof JSONObject) {
            final JSONObject c = (JSONObject) rawContext;
            final Iterator<String> keys = c.keys();
            while (keys.hasNext()) {
                final String key = keys.next();
                final Object value = c.opt(key);
                if (value instanceof String) { // non-string values are dropped
                    context.put(key, (String) value);
                }
            }
        }
        // A12: type and version are native constants; any JS value for them is ignored.
        final WrapperIdentity identity = new WrapperIdentity(
                WrapperIdentity.WRAPPER_TYPE,
                WrapperIdentity.WRAPPER_VERSION,
                PayloadJson.string(o, "build"),
                context);
        return runtime.registry.register(identity) ? Outcome.ok() : Outcome.fail(Outcome.Reason.FAILED);
    }

    // ---- SDK lifecycle --------------------------------------------------------------------------

    void launch(final Context context, final Object token, final Object optionsJson, final Done done) {
        if (!(token instanceof String) || ((String) token).isEmpty() || !(optionsJson instanceof String)) {
            done.done(Outcome.fail(Outcome.Reason.INVALID));
            return;
        }
        final Map<String, Serializable> options = LaunchOptions.parse((String) optionsJson);
        if (options == null) {
            done.done(Outcome.fail(Outcome.Reason.INVALID));
            return;
        }
        if (context == null) {
            // The plugin has no Context before it is attached: fail like any other launch failure.
            Diag.failure("launch", NullPointerException.class);
            done.done(Outcome.fail(Outcome.Reason.FAILED));
            return;
        }
        runtime.reportHandlers.jsLaunch(); // A52: a handler kept from the run before is dropped if the page does not set one soon
        // A44: a debuggable host app may carry a development endpoint in its manifest; a bad one refuses the launch (invalid), and so does one
        // that cannot be read (unavailable).
        try {
            final String endpoint = endpointSource.endpoint(context);
            if (endpoint != null) {
                options.put(DebugEndpoint.OPTION_KEY, endpoint);
            }
        } catch (final DebugEndpoint.Invalid bad) {
            done.done(Outcome.fail(Outcome.Reason.INVALID));
            return;
        } catch (final DebugEndpoint.Unreadable unknown) {
            // Fail closed: whether an override is configured is unknown, so nothing may go to the default backend (already logged).
            done.done(Outcome.fail(Outcome.Reason.UNAVAILABLE));
            return;
        } catch (final Throwable t) {
            Diag.failure("launch.endpoint", t.getClass());
            done.done(Outcome.fail(Outcome.Reason.UNAVAILABLE));
            return;
        }
        // A27: only a refusal the SDK makes synchronously (inside sdk.launch) rejects. A completion that
        // arrives after sdk.launch returned is ignored: the promise has already resolved ok, and the
        // lifecycle events report what happened.
        final AtomicBoolean answered = new AtomicBoolean();
        final AtomicBoolean inCall = new AtomicBoolean(true);
        final AtomicBoolean confirmed = new AtomicBoolean();
        // Watched BEFORE the SDK starts (it is held from its first frame): a trigger that lands while sdk.launch is still running is not lost.
        // Undone below when the SDK refuses, synchronously or later; a refusal changes nothing for a watch an earlier launch armed.
        final long armed = runtime.registry.startWatchingHold();
        try {
            sdk.launch(context, (String) token, options, ok -> {
                if (Boolean.TRUE.equals(ok)) {
                    confirmed.set(true);
                }
                if (inCall.get() && answered.compareAndSet(false, true)) {
                    if (!Boolean.TRUE.equals(ok)) {
                        runtime.registry.cancelWatchingHold(armed);
                    }
                    done.done(Boolean.TRUE.equals(ok) ? Outcome.ok() : Outcome.fail(Outcome.Reason.FAILED));
                } else if (!inCall.get() && !Boolean.TRUE.equals(ok)) {
                    runtime.registry.cancelWatchingHold(armed); // refused after the call returned: the promise is answered, but nothing records
                }
            });
        } catch (final Throwable t) {
            Diag.failure("launch", t.getClass());
            if (!confirmed.get()) {
                runtime.registry.cancelWatchingHold(armed); // a throw after the SDK confirmed the launch leaves it running held: keep the watch
            }
            if (answered.compareAndSet(false, true)) {
                done.done(Outcome.fail(Outcome.Reason.FAILED));
            }
        } finally {
            inCall.set(false);
        }
        if (answered.compareAndSet(false, true)) {
            done.done(Outcome.ok()); // submitted, no synchronous refusal
        }
    }

    void stop(final Done finalDone) {
        // A report created while the stop is still running (JS sends calls until the stop answers) is released when it answers.
        // A37: a created report does not outlive the SDK run it came from, whether or not the stop succeeds. A later run's report is left alone.
        // A40: open spans are cancelled the same way, with the same stop numbering.
        runtime.errorRun.incrementAndGet(); // reports still queued on the error lanes belong to the run that is ending
        final long watched = runtime.registry.liveLaunch();
        final int stopSeq = reports.beginStop();
        final int spanStop = spans.beginStop();
        final Done done = outcome -> {
            reports.releaseAfterStop(stopSeq);
            spans.releaseAfterStop(spanStop);
            finalDone.done(outcome);
        };
        final AtomicBoolean answered = new AtomicBoolean();
        // A17: no completion within 10 s rejects failed; a later completion is then ignored.
        final Runnable cancelDeadline = scheduler.schedule(() -> {
            if (answered.compareAndSet(false, true)) {
                done.done(Outcome.fail(Outcome.Reason.FAILED));
            }
        }, STOP_DEADLINE_MS);
        final AtomicBoolean released = new AtomicBoolean();
        try {
            sdk.stop(() -> {
                if (released.compareAndSet(false, true)) {
                    reports.releaseAfterStop(stopSeq); // also for a stop that finishes after its deadline answered: the SDK run is over
                    spans.releaseAfterStop(spanStop);
                }
                runtime.registry.stopWatchingHold(watched); // also for a stop that answers after its deadline, unless a newer launch armed its own watch
                if (answered.compareAndSet(false, true)) {
                    cancelDeadline.run();
                    done.done(Outcome.ok());
                }
            });
        } catch (final Throwable t) {
            Diag.failure("stop", t.getClass());
            if (answered.compareAndSet(false, true)) {
                cancelDeadline.run();
                done.done(Outcome.fail(Outcome.Reason.FAILED));
            }
        }
    }

    /** Deletes what the SDK collected on disk. `true` from the SDK is ok; anything else (SDK still running, a bundle in use) is failed. */
    void deleteCollectedData(final Object includingIntermediate, final Object includingBundles, final Done done) {
        if (!(includingIntermediate instanceof Boolean) || !(includingBundles instanceof Boolean)) {
            done.done(Outcome.fail(Outcome.Reason.INVALID));
            return;
        }
        final AtomicBoolean answered = new AtomicBoolean();
        try {
            sdk.deleteCollectedData((Boolean) includingIntermediate, (Boolean) includingBundles, ok -> {
                if (answered.compareAndSet(false, true)) {
                    done.done(Boolean.TRUE.equals(ok) ? Outcome.ok() : Outcome.fail(Outcome.Reason.FAILED));
                }
            });
        } catch (final Throwable t) {
            Diag.failure("deleteCollectedData", t.getClass());
            if (answered.compareAndSet(false, true)) {
                done.done(Outcome.fail(Outcome.Reason.FAILED));
            }
        }
    }

    // ---- data calls (A29) ---------------------------------------------------------------------------

    /** One SDK call that may throw; its outcome is code-only. */
    interface SdkCall {
        Outcome run();
    }

    static Outcome guarded(final String operation, final SdkCall call) {
        try {
            return call.run();
        } catch (final Throwable t) {
            Diag.failure(operation, t.getClass());
            return Outcome.fail(Outcome.Reason.FAILED);
        }
    }

    Outcome setUserIdentifier(final Object identifier) {
        if (!(identifier instanceof String) || ((String) identifier).isEmpty()) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        return guarded("setUserIdentifier", () -> {
            sdk.setUserIdentifier((String) identifier);
            return Outcome.ok();
        });
    }

    Outcome getUserIdentifier() {
        return guarded("getUserIdentifier", () -> Outcome.with("identifier", sdk.getUserIdentifier()));
    }

    Outcome clearUserIdentifier() {
        return guarded("clearUserIdentifier", () -> {
            sdk.clearUserIdentifier();
            return Outcome.ok();
        });
    }

    // ---- blackout (A34) -----------------------------------------------------------------------------

    Outcome startBlackout() {
        return guarded("startBlackout", () -> {
            sdk.startBlackout();
            return Outcome.ok();
        });
    }

    Outcome endBlackout() {
        return guarded("endBlackout", () -> {
            sdk.endBlackout();
            return Outcome.ok();
        });
    }

    Outcome isBlackout() {
        return guarded("isBlackout", () -> Outcome.with("blackout", sdk.isBlackout()));
    }

    // ---- view hierarchy (A41) -----------------------------------------------------------------------

    Outcome captureViewHierarchy() {
        return guarded("captureViewHierarchy", () -> {
            sdk.captureViewHierarchy();
            return Outcome.ok();
        });
    }

    private static boolean validName(final Object name) {
        return name instanceof String && !((String) name).isEmpty();
    }

    Outcome setAttribute(final Object name, final Object json) {
        final Object value = validName(name) ? ScalarJson.parseScalar(json) : null;
        if (value == null) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        return guarded("setAttribute", () -> {
            sdk.setAttribute((String) name, (Serializable) value);
            // The SDK's write is void and drops a value over its size limits without a signal: read it back.
            // A dropped write leaves the previous value in place, so there is nothing to restore.
            return keptAsSent(value, sdk.getAttribute((String) name)) ? Outcome.ok() : Outcome.fail(Outcome.Reason.FAILED);
        });
    }

    /**
     * Whether the SDK holds {@code stored} for an attribute written as {@code sent} (a String, Boolean, Long or Double from
     * {@link ScalarJson}). The comparison is exact and each kind must be kept: a kept write reads back the very value that was
     * sent, so a 32-bit float read-back (the copy loaded from storage) means the write was not kept.
     */
    static boolean keptAsSent(final Object sent, final Object stored) {
        if (stored == null) {
            return false;
        }
        if (sent instanceof String || sent instanceof Boolean) {
            return sent.equals(stored);
        }
        if (sent instanceof Double) {
            return stored instanceof Double && ((Double) sent).doubleValue() == ((Double) stored).doubleValue();
        }
        if (sent instanceof Long) {
            return (stored instanceof Long || stored instanceof Integer)
                    && ((Long) sent).longValue() == ((Number) stored).longValue();
        }
        return false;
    }

    /** The JSON text of the scalar attribute; null (JSON null) when it is absent or not a scalar. */
    Outcome getAttribute(final Object name) {
        if (!validName(name)) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        return guarded("getAttribute", () -> Outcome.with("json", ScalarJson.toText(sdk.getAttribute((String) name))));
    }

    /** A JSON object text of the scalar attributes; a non-scalar value is left out. */
    Outcome getAllAttributes() {
        return guarded("getAllAttributes", () -> Outcome.with("json", ScalarJson.toObjectText(sdk.getAllAttributes())));
    }

    // ---- report colors (A49) ------------------------------------------------------------------------

    /**
     * {@code json} is an object text of camelCase color names to {@code #rrggbbaa}. All of it is checked before anything is set: an unknown name,
     * a color of another form, a non-string or a text that is not such an object is {@code invalid} and sets nothing. Every name has an
     * Android key, so nothing is skipped; the answer is the skipped names as an array text, as on iOS.
     */
    Outcome setAppearance(final Object json) {
        final java.util.LinkedHashMap<String, Object> given = ScalarJson.parseFlatObject(json);
        if (given == null) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final Integer[] colors = new Integer[ReportColors.NAMES.length];
        for (final Map.Entry<String, Object> entry : given.entrySet()) {
            final int at = ReportColors.indexOf(entry.getKey());
            final Integer color = at < 0 ? null : ReportColors.parse(entry.getValue());
            if (color == null) {
                return Outcome.fail(Outcome.Reason.INVALID);
            }
            colors[at] = color;
        }
        return guarded("setAppearance", () -> {
            for (int i = 0; i < colors.length; i++) {
                if (colors[i] != null) {
                    sdk.setReportColor(ReportColors.KEYS[i], colors[i].intValue());
                }
            }
            return Outcome.with("json", "[]");
        });
    }

    /** An object text of the names the SDK holds a color for, as {@code #rrggbbaa}. */
    Outcome getAppearance() {
        return guarded("getAppearance", () -> {
            final java.util.LinkedHashMap<String, Object> held = new java.util.LinkedHashMap<>();
            for (int i = 0; i < ReportColors.NAMES.length; i++) {
                final Integer color = sdk.getReportColor(ReportColors.KEYS[i]);
                if (color != null) {
                    held.put(ReportColors.NAMES[i], ReportColors.format(color.intValue()));
                }
            }
            return Outcome.with("json", ScalarJson.toObjectText(held));
        });
    }

    // ---- launch options (A42) ------------------------------------------------------------------------

    /** The options in effect as JSON object text (internal keys left out, see {@link ReportedOptions}). A null answer from the SDK is a failure. */
    Outcome getLaunchOptions() {
        return guarded("getLaunchOptions", () -> optionsOutcome(sdk.getLaunchOptions()));
    }

    /** Only the options the app passed, as JSON object text. */
    Outcome getHostLaunchOptions() {
        // Nothing passed (before any launch) reads as the empty object; only the options in effect can fail for lack of an answer.
        return guarded("getHostLaunchOptions", () -> {
            final Map<String, ?> host = sdk.getHostLaunchOptions();
            return optionsOutcome(host == null ? java.util.Collections.<String, Object>emptyMap() : host);
        });
    }

    // ---- build token fingerprint (A48) --------------------------------------------------------------

    /** The fingerprint the build recorded in the app, or the empty string. A missing record is not a failure; only an exception is. */
    Outcome getBuildTokenFingerprint(final Context context) {
        return guarded("getBuildTokenFingerprint", () -> {
            final String value = fingerprintSource.fingerprint(context);
            return Outcome.with("fingerprint", value == null ? "" : value);
        });
    }

    /** The options in effect: {@code defaults} with {@code set} laid over them (either may be null). */
    static Map<String, java.io.Serializable> mergeOptions(final Map<String, java.io.Serializable> defaults,
            final Map<String, java.io.Serializable> set) {
        final Map<String, java.io.Serializable> merged = new HashMap<>();
        if (defaults != null) {
            merged.putAll(defaults);
        }
        if (set != null) {
            for (final Map.Entry<String, java.io.Serializable> entry : set.entrySet()) {
                // An unset option (null) leaves its default in place.
                if (entry.getValue() != null) {
                    merged.put(entry.getKey(), entry.getValue());
                }
            }
        }
        return merged;
    }

    private static Outcome optionsOutcome(final Map<String, ?> options) {
        return options == null ? Outcome.fail(Outcome.Reason.FAILED) : Outcome.with("json", ReportedOptions.toObjectText(options));
    }

    Outcome clearAttribute(final Object name) {
        if (!validName(name)) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        return guarded("clearAttribute", () -> {
            sdk.clearAttribute((String) name);
            return Outcome.ok();
        });
    }

    Outcome clearAllAttributes() {
        return guarded("clearAllAttributes", () -> {
            sdk.clearAllAttributes();
            return Outcome.ok();
        });
    }

    /** {@code paramsJson} is null (JSON null included) for no parameters, else the JSON text of a flat object of scalars. */
    Outcome event(final Object name, final Object paramsJson) {
        if (!validName(name)) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        HashMap<String, Object> params = null;
        if (paramsJson != null && !JSONObject.NULL.equals(paramsJson)) {
            final LinkedHashMap<String, Object> parsed = ScalarJson.parseFlatObject(paramsJson);
            if (parsed == null) {
                return Outcome.fail(Outcome.Reason.INVALID);
            }
            params = new HashMap<>(parsed);
        }
        final HashMap<String, Object> forwarded = params;
        return guarded("event", () -> {
            sdk.event((String) name, forwarded);
            return Outcome.ok();
        });
    }

    Outcome trace(final Object name, final Object json) {
        final Object value = validName(name) ? ScalarJson.parseScalar(json) : null;
        if (value == null) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        return guarded("trace", () -> {
            sdk.trace((String) name, value);
            return Outcome.ok();
        });
    }

    // ---- error calls (A30) ----------------------------------------------------------------------------

    /** Frames in the whole document, the cause chain included. */
    static final int MAX_FRAMES = 64;
    /** Causes followed below the root. */
    static final int MAX_CAUSE_DEPTH = 4;
    /** The longest document text accepted, in UTF-16 units. */
    static final int MAX_DOCUMENT = 256 * 1024;

    /** The parsed A43 payload: the document text (verbatim) and the options. */
    private static final class ErrorReport {
        CapacitorWebException throwable;
        String domain;
        Integer skipFrames;
    }

    private static Integer smallInt(final Object value) {
        final Long l = PayloadJson.integral(value);
        return l == null || l < Integer.MIN_VALUE || l > Integer.MAX_VALUE ? null : l.intValue();
    }

    /** One node of the document (the root or a cause). Frames are counted against {@code budget[0]}. */
    private static boolean validNode(final JSONObject node, final int depth, final int[] budget) {
        final String name = PayloadJson.string(node, "name");
        if (name == null || name.isEmpty() || PayloadJson.string(node, "message") == null
                || !(node.opt("frames") instanceof JSONArray)) {
            return false;
        }
        final JSONArray list = (JSONArray) node.opt("frames");
        budget[0] -= list.length();
        if (budget[0] < 0) {
            return false;
        }
        for (int i = 0; i < list.length(); i++) {
            final Object item = list.opt(i);
            if (!(item instanceof JSONObject)) {
                return false;
            }
            final JSONObject f = (JSONObject) item;
            if (PayloadJson.string(f, "function") == null || PayloadJson.string(f, "file") == null
                    || smallInt(f.opt("line")) == null || smallInt(f.opt("column")) == null
                    || (f.has("debug_id") && PayloadJson.string(f, "debug_id") == null)) {
                return false;
            }
        }
        if (!node.has("cause")) {
            return true;
        }
        final Object cause = node.opt("cause");
        return cause instanceof JSONObject && depth < MAX_CAUSE_DEPTH && validNode((JSONObject) cause, depth + 1, budget);
    }

    /** Whether the document text is the A43 object: a node plus a non-empty {@code signature} and optional {@code debug_ids}. */
    private static boolean validDocument(final String text) {
        if (text.length() > MAX_DOCUMENT) {
            return false;
        }
        final JSONObject doc = PayloadJson.parseObject(text);
        if (doc == null || !validNode(doc, 0, new int[] {MAX_FRAMES})) {
            return false;
        }
        final String signature = PayloadJson.string(doc, "signature");
        if (signature == null || signature.isEmpty()) {
            return false;
        }
        if (doc.has("debug_ids")) {
            final Object ids = doc.opt("debug_ids");
            if (!(ids instanceof JSONObject)) {
                return false;
            }
            final JSONObject map = (JSONObject) ids;
            final java.util.Iterator<String> keys = map.keys();
            while (keys.hasNext()) {
                if (!(map.opt(keys.next()) instanceof String)) {
                    return false;
                }
            }
        }
        return true;
    }

    /** Strict parse of the payload; null for anything that is not exactly the documented shape. */
    private static ErrorReport parseError(final Object json) {
        final JSONObject o = PayloadJson.parseObject(json);
        if (o == null) {
            return null;
        }
        final String document = PayloadJson.string(o, "document");
        if (document == null || !validDocument(document)) {
            return null;
        }
        final ErrorReport report = new ErrorReport();
        if (o.has("domain")) {
            report.domain = PayloadJson.string(o, "domain");
            if (report.domain == null) {
                return null;
            }
        }
        if (o.has("skipFrames")) {
            report.skipFrames = smallInt(o.opt("skipFrames"));
            if (report.skipFrames == null || report.skipFrames < 0) {
                return null;
            }
        }
        report.throwable = new CapacitorWebException(document);
        return report;
    }

    /**
     * Parses on the caller's thread and returns the SDK call to run later (on a lane), or null for a payload that is not the
     * documented shape (the caller answers {@code invalid} at once, without taking a lane slot).
     */
    BridgeOps.LaneWork prepareLogException(final Object json) {
        final ErrorReport report = parseError(json);
        if (report == null) {
            return null;
        }
        final int run = runtime.errorRun.get();
        return () -> run != runtime.errorRun.get() ? Outcome.fail(Outcome.Reason.STALE) : guarded("logException", () -> {
            if (report.domain == null && report.skipFrames == null) {
                sdk.logException(report.throwable);
            } else {
                sdk.logException(report.throwable, report.domain, report.skipFrames == null ? 0 : report.skipFrames);
            }
            return Outcome.ok();
        });
    }

    /** domain and skipFrames have no counterpart on the SDK's unhandled variant and are ignored. */
    BridgeOps.LaneWork prepareLogUnhandledException(final Object json) {
        final ErrorReport report = parseError(json);
        if (report == null) {
            return null;
        }
        final int run = runtime.errorRun.get();
        return () -> run != runtime.errorRun.get() ? Outcome.fail(Outcome.Reason.STALE) : guarded("logUnhandledException", () -> {
            sdk.logUnhandledException(report.throwable);
            return Outcome.ok();
        });
    }

    /** Parse and call in one step, on the calling thread. */
    Outcome logException(final Object json) {
        final BridgeOps.LaneWork call = prepareLogException(json);
        return call == null ? Outcome.fail(Outcome.Reason.INVALID) : call.run();
    }

    Outcome logUnhandledException(final Object json) {
        final BridgeOps.LaneWork call = prepareLogUnhandledException(json);
        return call == null ? Outcome.fail(Outcome.Reason.INVALID) : call.run();
    }

    /**
     * Schedules the SDK's test crash and resolves. The SDK call throws on purpose, so it must not run inside {@link #guarded}
     * (which would turn the crash into a failed reject): it runs as its own task on the main looper, where nothing catches it.
     * Fails code-only only if the task cannot be scheduled.
     */
    Outcome testNativeCrash() {
        try {
            uncaught.execute(sdk::testCrash);
        } catch (final Throwable t) {
            Diag.failure("testNativeCrash", t.getClass());
            return Outcome.fail(Outcome.Reason.FAILED);
        }
        return Outcome.ok();
    }

    // ---- report calls (A31) ---------------------------------------------------------------------------

    /** The severities both platforms share (the SDK's 1..5); anything else is invalid. */
    static final int SEVERITY_MIN = 1;
    static final int SEVERITY_MAX = 5;

    /** The parsed shared fields of a report call; {@code ok} is false for anything outside the documented shape. */
    private static final class ReportFields {
        boolean ok;
        IssueSeverity severity;
        ArrayList<String> labels;
    }

    private static ReportFields reportFields(final Object severity, final Object labelsJson) {
        final ReportFields fields = new ReportFields();
        if (severity != null && !JSONObject.NULL.equals(severity)) {
            final Long level = severity instanceof Number ? PayloadJson.integral(severity) : null;
            if (level == null || level < SEVERITY_MIN || level > SEVERITY_MAX) {
                return fields;
            }
            fields.severity = IssueSeverity.fromIntValue(level.intValue());
        }
        if (labelsJson != null && !JSONObject.NULL.equals(labelsJson)) {
            final ArrayList<String> labels = ScalarJson.parseStringArray(labelsJson);
            if (labels == null) {
                return fields;
            }
            fields.labels = labels;
        }
        fields.ok = true;
        return fields;
    }

    /** The SDK's per-call options for a report: null (all defaults), or the video left out. */
    static Map<String, Object> uploadOptions(final boolean videoIncluded) {
        if (videoIncluded) {
            return null;
        }
        final Map<String, Object> options = new HashMap<>(2);
        options.put(com.bugsee.library.contracts.options.ReportOptions.VideoIncluded, Boolean.FALSE);
        return options;
    }

    /** Files a report: {@code summary} and {@code description} are strings (empty is fine), {@code videoIncluded} a real boolean. */
    Outcome upload(final Object summary, final Object description, final Object severity, final Object labelsJson,
            final Object videoIncluded) {
        final ReportFields fields = reportFields(severity, labelsJson);
        if (!(summary instanceof String) || !(description instanceof String) || !(videoIncluded instanceof Boolean) || !fields.ok) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        return guarded("upload", () -> {
            sdk.upload((String) summary, (String) description, fields.severity, fields.labels, (Boolean) videoIncluded);
            return Outcome.ok();
        });
    }

    /**
     * Relays a notification (A38). {@code title} is a non-empty string, {@code body} null (JSON null included) or a string, {@code severity} null
     * or an integer 1..5, {@code fieldsJson} null or the JSON text of an object whose values are all strings (kept in the text's order),
     * {@code urgent} a real boolean. Whether a title is blank is the JS layer's check; native refuses only the empty one.
     */
    Outcome notify(final Object title, final Object body, final Object severity, final Object fieldsJson, final Object urgent) {
        final ReportFields level = reportFields(severity, null);
        final boolean bodyOk = body == null || JSONObject.NULL.equals(body) || body instanceof String;
        Map<String, String> fields = null;
        boolean fieldsOk = true;
        if (fieldsJson != null && !JSONObject.NULL.equals(fieldsJson)) {
            final java.util.LinkedHashMap<String, Object> parsed = ScalarJson.parseFlatObject(fieldsJson);
            fieldsOk = parsed != null;
            if (fieldsOk) {
                fields = new java.util.LinkedHashMap<>();
                for (final Map.Entry<String, Object> entry : parsed.entrySet()) {
                    if (!(entry.getValue() instanceof String)) {
                        fieldsOk = false;
                        break;
                    }
                    fields.put(entry.getKey(), (String) entry.getValue());
                }
            }
        }
        if (!(title instanceof String) || ((String) title).isEmpty() || !bodyOk || !level.ok || !fieldsOk || !(urgent instanceof Boolean)) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final String bodyText = body instanceof String ? (String) body : null;
        final Map<String, String> rows = fields;
        return guarded("notify", () -> {
            sdk.notify((String) title, bodyText, level.severity, rows, (Boolean) urgent);
            return Outcome.ok();
        });
    }

    /**
     * Opens the report dialog from the main looper and answers once the SDK call returned (or threw). {@code summary} and
     * {@code description} are null (JSON null included) or strings. The task is the only place the SDK is called, so a payload that
     * is not valid never reaches the main looper.
     */
    void showReportDialog(final Object summary, final Object description, final Object severity, final Object labelsJson,
            final Done done) {
        final boolean summaryOk = summary == null || JSONObject.NULL.equals(summary) || summary instanceof String;
        final boolean descriptionOk = description == null || JSONObject.NULL.equals(description) || description instanceof String;
        final ReportFields fields = reportFields(severity, labelsJson);
        if (!summaryOk || !descriptionOk || !fields.ok) {
            done.done(Outcome.fail(Outcome.Reason.INVALID));
            return;
        }
        final String summaryText = summary instanceof String ? (String) summary : null;
        final String descriptionText = description instanceof String ? (String) description : null;
        final AtomicBoolean answered = new AtomicBoolean();
        try {
            uncaught.execute(() -> {
                final Outcome outcome = guarded("showReportDialog", () -> {
                    sdk.showReportDialog(summaryText, descriptionText, fields.severity, fields.labels);
                    return Outcome.ok();
                });
                if (answered.compareAndSet(false, true)) {
                    done.done(outcome);
                }
            });
        } catch (final Throwable t) {
            Diag.failure("showReportDialog", t.getClass());
            if (answered.compareAndSet(false, true)) {
                done.done(Outcome.fail(Outcome.Reason.FAILED));
            }
        }
    }

    // ---- report handler (A52) -----------------------------------------------------------------------

    /** The SDK's option for how long it waits for one report-handler callback, in seconds (the key is the published option name). */
    static final String HANDLER_TIMEOUT_OPTION = "com.bugsee.option.config.report-handler-callback-timeout";

    /** {@code setReportHandler}: both flags must be real booleans. */
    Outcome setReportHandler(final Object before, final Object after) {
        if (!(before instanceof Boolean) || !(after instanceof Boolean)) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        return guarded("setReportHandler", () -> {
            runtime.reportHandlers.setPhases((Boolean) before, (Boolean) after);
            return Outcome.ok();
        });
    }

    /** {@code completeReportHandler}: a handle that is gone resolves; only a malformed call is invalid. */
    Outcome completeReportHandler(final Object handle, final Object failed) {
        if (!(handle instanceof String) || ((String) handle).isEmpty() || !(failed instanceof Boolean)) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        return guarded("completeReportHandler", () -> {
            runtime.reportHandlers.complete((String) handle, (Boolean) failed);
            return Outcome.ok();
        });
    }

    private static final java.util.regex.Pattern PLAIN_NUMBER = java.util.regex.Pattern.compile("[+-]?(\\d+\\.?\\d*|\\.\\d+)([eE][+-]?\\d+)?");

    /**
     * What the pipeline reads for its deadline: the SDK's per-callback timeout in seconds: a number, or plain numeric text (a host may supply the option as text; a number that is not whole is read as the lower whole number, at least 1). Absent: null (the default).
     * Present but neither (not a number, not plain numeric text, NaN): {@link ReportHandlerPipeline#OPTION_UNPARSEABLE}, because the SDK may then wait less than native assumes, so native takes a short window.
     */
    private Integer handlerTimeoutSeconds() {
        final Map<String, ?> options = sdk.getLaunchOptions();
        final Object raw = options == null ? null : options.get(HANDLER_TIMEOUT_OPTION);
        if (raw == null) {
            return null;
        }
        final double d;
        if (raw instanceof CharSequence) {
            final String text = raw.toString().trim();
            if (!PLAIN_NUMBER.matcher(text).matches()) {
                return ReportHandlerPipeline.OPTION_UNPARSEABLE;
            }
            try {
                d = Double.parseDouble(text);
            } catch (final NumberFormatException e) {
                return ReportHandlerPipeline.OPTION_UNPARSEABLE;
            }
        } else if (raw instanceof Number) {
            d = ((Number) raw).doubleValue();
        } else {
            return ReportHandlerPipeline.OPTION_UNPARSEABLE;
        }
        if (Double.isNaN(d)) {
            return ReportHandlerPipeline.OPTION_UNPARSEABLE;
        }
        double whole = d;
        final boolean underflow = d == 0.0 && raw instanceof CharSequence && isPositiveText(raw.toString().trim());
        if (underflow) {
            whole = 1.0; // a positive text that underflows to 0 is a fraction of a second, like 0.5
        } else if (!Double.isInfinite(d) && d != Math.rint(d)) {
            // Not a whole number: the SDK may round it down, so native takes the lower whole number (an option under 2 s leaves under a second after its margin: stripped at once).
            whole = d < 0 ? Math.floor(d) : Math.max(1.0, Math.floor(d)); // negative: the default, as for a whole negative
        }
        final Long integral = PayloadJson.integral(whole);
        return integral == null || integral > Integer.MAX_VALUE || integral <= Integer.MIN_VALUE ? null : Integer.valueOf(integral.intValue());
    }

    /** Plain numeric text (already matched by {@link #PLAIN_NUMBER}) that is positive: no minus sign and a non-zero digit before any exponent. */
    private static boolean isPositiveText(final String text) {
        if (text.startsWith("-")) {
            return false;
        }
        for (int i = 0; i < text.length(); i++) {
            final char c = text.charAt(i);
            if (c == 'e' || c == 'E') {
                return false;
            }
            if (c >= '1' && c <= '9') {
                return true;
            }
        }
        return false;
    }

    /** The shared deadline thread, for the pieces that arm a timer without owning a {@link BridgeOps}. */
    static Scheduler deadlineScheduler() {
        return DeadlineThread.INSTANCE;
    }

    // ---- data replies -----------------------------------------------------------------------------

    Outcome dataReply(final Object id, final Object hasPayload, final Object payload) {
        if (!(id instanceof String) || ((String) id).isEmpty() || !(hasPayload instanceof Boolean)) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final boolean has = (Boolean) hasPayload;
        if (has && !(payload instanceof String)) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        runtime.data.reply((String) id, has, has ? (String) payload : null);
        return Outcome.ok();
    }

    // ---- secure rectangles --------------------------------------------------------------------------

    /** Complete publish schema (A8, A21): any other field, {@code claim} included, is invalid. */
    static final java.util.Set<String> PUBLISH_FIELDS = new java.util.HashSet<>(
            java.util.Arrays.asList("surface", "display", "dpr", "viewportScale", "rects", "page"));

    /**
     * A8, A21: {@code { surface, display (ignored), dpr, viewportScale, rects, page }}. {@code page}
     * is REQUIRED and must be an integer; a payload that cannot be parsed, has an unknown field, a
     * bad surface or rects, or a missing/non-integer page is {@code invalid}; it stores nothing, and marks that surface unknown
     * (fail closed) when it can be attributed: always for main, only with a readable page for any other surface.
     * A page that is not the current generation is {@code stale}: nothing is stored and the main
     * surface is (or becomes) UNKNOWN, i.e. fail closed. A missing or bad dpr/viewportScale is
     * accepted and makes that surface fail closed.
     */
    Outcome publishSecureRectangles(final Object json) {
        final JSONObject o = PayloadJson.parseObject(json);
        if (o == null) {
            // Cannot attribute the payload to a surface or a page, so nothing can be marked here.
            // The JS side must treat the rejection as "my set is not in force" and republish.
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final Outcome outcome = publishParsed(o);
        if (outcome.reason == Outcome.Reason.INVALID) {
            // FAIL CLOSED: a rejected publish must never leave the previous rectangles in force as if
            // they were current. When the surface and the page can be read, mark that surface unknown.
            final String surface = PayloadJson.string(o, "surface");
            final Long page = PayloadJson.integral(o.opt("page"));
            if (surface != null && !surface.isEmpty()) {
                final boolean main = SecureRectangleStore.MAIN_SURFACE.equals(surface);
                // Main is marked even when the page is unreadable (there is one main surface, so the
                // attribution is certain). A non-main surface needs a readable page, so junk names create nothing.
                if (main || page != null) {
                    runtime.secure.failClosedAfterInvalid(page == null ? 0L : page, surface);
                }
                // An old page's malformed publish leaves main masked, and the current page has no reason to republish: tell it (A26).
                if (main && page != null && page != (long) runtime.secure.page()) {
                    return Outcome.invalidFromOldMainPage();
                }
            }
        }
        return outcome;
    }

    private Outcome publishParsed(final JSONObject o) {
        final Iterator<String> keys = o.keys();
        while (keys.hasNext()) {
            if (!PUBLISH_FIELDS.contains(keys.next())) {
                return Outcome.fail(Outcome.Reason.INVALID);
            }
        }
        final String surface = PayloadJson.string(o, "surface");
        final Object rects = o.opt("rects");
        final Long page = PayloadJson.integral(o.opt("page"));
        if (surface == null || surface.isEmpty() || !(rects instanceof JSONArray) || page == null) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final JSONArray list = (JSONArray) rects;
        if (list.length() > SecureRectangleStore.MAX_RECTS_PER_PUBLISH) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final double[] flat = new double[list.length() * 4];
        for (int i = 0; i < list.length(); i++) {
            final Object item = list.opt(i);
            if (!(item instanceof JSONArray) || ((JSONArray) item).length() != 4) {
                return Outcome.fail(Outcome.Reason.INVALID);
            }
            for (int j = 0; j < 4; j++) {
                final Double value = PayloadJson.number(((JSONArray) item).opt(j));
                if (value == null) {
                    return Outcome.fail(Outcome.Reason.INVALID);
                }
                flat[i * 4 + j] = value;
            }
        }
        final Double dpr = PayloadJson.number(o.opt("dpr"));
        final Double viewportScale = PayloadJson.number(o.opt("viewportScale"));
        // The page check and the write are ONE step inside the store's lock (A24).
        final SecureRectangleStore.PublishResult result = runtime.secure.publish(page, surface,
                dpr == null ? Double.NaN : dpr, viewportScale == null ? Double.NaN : viewportScale, flat);
        if (result == SecureRectangleStore.PublishResult.STALE) {
            return SecureRectangleStore.MAIN_SURFACE.equals(surface)
                    ? Outcome.staleMainPublish() : Outcome.fail(Outcome.Reason.STALE);
        }
        return Outcome.ok();
    }

    Outcome releaseSecureSurface(final Object surface) {
        return releaseSecureSurface(surface, null);
    }

    Outcome releaseSecureSurface(final Object surface, final Object page) {
        if (!(surface instanceof String) || ((String) surface).isEmpty()) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        Long issuedPage = null;
        if (page != null && page != JSONObject.NULL) {
            issuedPage = PayloadJson.integral(page);
            if (issuedPage == null) {
                return Outcome.fail(Outcome.Reason.INVALID);
            }
        }
        runtime.secure.release((String) surface, issuedPage);
        return Outcome.ok();
    }

    // ---- startup hold ---------------------------------------------------------------------------------

    /**
     * Releases the startup hold on the LATEST channel; when none has arrived yet the request is remembered
     * and applied on arrival (also to a replacement channel). Idempotent, OK either way.
     */
    Outcome wrapperReady() {
        return runtime.registry.requestReady() ? Outcome.ok() : Outcome.fail(Outcome.Reason.FAILED);
    }
}
