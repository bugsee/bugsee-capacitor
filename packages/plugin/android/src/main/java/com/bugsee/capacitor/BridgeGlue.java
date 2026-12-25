package com.bugsee.capacitor;

import android.content.Context;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Everything the Capacitor plugin does apart from talking to Capacitor itself: which payload
 * field each method reads, which event name and fields native emits, the reject codes, the
 * page-navigation fail-closed hooks. {@link BugseeWrapperBridge} only adapts {@code PluginCall}
 * to {@link Call} and {@code Plugin} to {@link Host}, so all of this is unit-testable on a JVM.
 */
final class BridgeGlue implements EventEmitter {
    /** The Capacitor WebView that hosts the app (amendment A5). */
    static final String MAIN_SURFACE = SecureRectangleStore.MAIN_SURFACE;
    static final String EVENT_PAGE_CHANGED = "pageChanged";

    /** What a plugin call offers. */
    interface Call {
        /** The raw field of the call's data object, or null. */
        Object opt(String key);

        void resolve();

        void resolveWith(Map<String, Object> result);

        /** Rejects with a code and NO message. */
        void rejectCode(String code);
    }

    /** What the plugin offers for native-to-JS events. */
    interface Host {
        void notifyListeners(String event, Map<String, Object> payload);

        boolean hasListeners(String event);

    }

    private final WrapperRuntime runtime;
    private final BridgeOps ops;
    private final Host host;

    BridgeGlue(final WrapperRuntime runtime, final BridgeOps ops, final Host host) {
        this.runtime = runtime;
        this.ops = ops;
        this.host = host;
    }

    // ---- plugin lifecycle hooks -----------------------------------------------------------------

    /** Plugin loaded: native events now have somewhere to go (buffered until a listener attaches). */
    void onLoad() {
        runtime.hub.setEmitter(this);
    }

    void onDestroy() {
        // A30: this instance sends no more to the process-wide error lanes; the reports it already queued are still filed.
        ops.closeErrorLanes();
        runtime.hub.clearEmitter(this);
        giveUpStartupHold(); // the page this instance served is going away: its JS will not say ready
        // A37: the page that held a handle goes with its WebView; native drops the report this instance handed out (not another
        // instance's) instead of keeping its bytes until the time to live. A stale handle is answered stale and does nothing.
        destroyed = true; // before the reads below: a create that answers meanwhile sees it (see createReport)
        final String owned = ownedReport;
        if (owned != null) {
            ops.reports().discard(owned);
        }
        // A create of this instance still waiting for the SDK is ended too: its answer has nowhere to go, and the SDK's late report is refused and discarded.
        ops.reports().releaseReservation(ownedStamp);
        // A40: the spans this instance started are cancelled with it (the SDK would keep their transactions open); another instance's are left.
        ops.spans().releaseOwned(this);
    }

    /**
     * {@code addListener} ran. The first {@code lifecycle} listener drains the buffer (A11).
     * Plugin listeners are never purged (A21): Capacitor 6's {@code bridge.reset()} leaves them,
     * a stale JS callback is ignored by the WebView, a data request sent to a dead listener is
     * answered null at the 450 ms deadline, and lifecycle events lost in the gap are recovered by
     * {@code getStatus}.
     */
    void onListenerAdded(final String eventName) {
        if (EmitterHub.EVENT_LIFECYCLE.equals(eventName)) {
            runtime.hub.lifecycleListenerAttached(this);
        }
    }

    /** Answers, at the moment of asking, whether document commits are delivered (see {@link #setCommitProbe}). */
    interface CommitProbe {
        boolean active();
    }

    private volatile CommitProbe commitProbe = () -> false;

    /**
     * The commit probe (A25), evaluated at EVERY use: with an active commit hook the page generation
     * bumps at document commit, so the old document (still alive during navigation) keeps its token
     * and its rectangles stay correct. When the probe says no (API 22 has no such callback, the host
     * replaced our WebViewClient after load, or it was never installed) native falls back to
     * bumping at {@link #onPageStarted()}, a documented weaker mode in which the old document may
     * obtain the new token. Deciding once at load would leave the old rectangles in force on the
     * new document if the client were replaced later.
     */
    void setCommitProbe(final CommitProbe probe) {
        commitProbe = probe == null ? () -> false : probe;
    }

    /** Convenience for a fixed answer. */
    void setCommitHook(final boolean installed) {
        commitProbe = () -> installed;
    }

    private boolean commitActive() {
        try {
            return commitProbe.active();
        } catch (final Throwable t) {
            Diag.failure("commitProbe", t.getClass());
            return false; // cannot tell: use the stricter fallback
        }
    }

    /**
     * One new page generation: the store bumps it, drops non-main lanes and marks main unknown in
     * one atomic step (A24); then {@code pageChanged} is emitted (A22). No lifecycle re-buffering.
     *
     * <p>ASSUMPTION (UNVERIFIED on device, A24): the Capacitor WebView does not restore pages from
     * a back/forward cache, so every page the user can see goes through a commit (or, in the
     * fallback mode, a page start). If it does, a restored page would show with no notification and
     * a stale token. It would need a hook that fires on restore (a JS {@code pageshow} handler with
     * {@code event.persisted} calling into native) which calls this method, as iOS does.
     */
    private void startNewPage() {
        pendingCommit.set(false);
        // A37: the page that held the handle is gone; native drops the report with it.
        ops.reports().release();
        ops.spans().release(); // A40: the page that held the span handles is gone
        final int page = runtime.secure.startNewPage();
        // The JS that was to say ready belongs to the page that is gone; main is unknown now, so the release masks the whole display.
        runtime.abandonStartupHold(false);
        // A52: the page that was asked to run the handler is gone: its deliveries end stripped. After the bump, so a callback that comes in
        // from here on finds the handler not set on the new page and is not asked.
        runtime.reportHandlers.pageStarted();
        emitPageChanged(page);
    }

    /** A page start in the fallback mode has not finished loading yet (see {@link #onPageLoaded}). */
    private volatile boolean fallbackNavigation;
    /** Set (UI thread) while our commit-capable client is dispatching a navigation start. */
    private volatile boolean commitClientStarting;
    /** A commit-mode start was seen and its commit has not arrived yet. */
    private final java.util.concurrent.atomic.AtomicBoolean pendingCommit = new java.util.concurrent.atomic.AtomicBoolean();

    /** From {@link CommitAwareWebViewClient#onPageStarted}: brackets its dispatch to the page listener. */
    void commitClientStarting(final boolean starting) {
        commitClientStarting = starting;
    }

    /**
     * The commit hook went away after a commit-mode start (the client was replaced before the commit):
     * no commit will arrive, so bump now. Called from the page-finished hook and, as a backstop, before
     * each publish (the publish then goes stale and JS refreshes its token).
     */
    private boolean bumpIfCommitLost() {
        if (pendingCommit.get() && !commitActive() && pendingCommit.compareAndSet(true, false)) {
            startNewPage();
            return true;
        }
        return false;
    }

    /** A22/A26: tell JS listeners (if any) which page generation is current. */
    private void emitPageChanged(final int page) {
        try {
            if (host.hasListeners(EVENT_PAGE_CHANGED)) {
                final Map<String, Object> payload = new LinkedHashMap<>();
                payload.put("page", page);
                host.notifyListeners(EVENT_PAGE_CHANGED, payload);
            }
        } catch (final Throwable t) {
            Diag.failure("pageChanged", t.getClass());
        }
    }

    /**
     * A25: the new document committed ({@code WebViewClient.onPageCommitVisible}, API 23+). Only
     * acts when the commit hook is installed; otherwise {@link #onPageStarted()} already bumped.
     */
    void onDocumentCommitted() {
        if (commitActive()) {
            startNewPage();
        }
    }

    /**
     * A10, A21, A25: navigation start. Only fires if the host's WebViewClient extends
     * Capacitor's {@code BridgeWebViewClient} (a host that replaces it loses this hook; the SDK
     * pull then still fails closed on a detached view, but a reload of an attached view is not
     * seen). The page generation is incremented and the main surface becomes unknown, unless the
     * start was dispatched by our commit-capable client (then the commit bumps).
     */
    void onPageStarted() {
        if (!(commitClientStarting && commitActive())) {
            // fallback (API 22 / customised client / a client set directly on the WebView): weaker mode, see setCommitHook
            fallbackNavigation = true;
            startNewPage();
            return;
        }
        // Commit mode: the old document is still shown and its rectangles are still correct. Its main
        // rectangles stay served until the commit, even if the new document publishes first.
        pendingCommit.set(true);
        runtime.secure.carryOverMain();
    }

    /** A navigation start that may have been lost before the page listener was registered (no client to ask). */
    void onMissedPageStart() {
        if (!commitActive()) {
            fallbackNavigation = true;
            startNewPage();
        }
    }

    /**
     * Capacitor's page-finished hook. After a commit-mode start with no commit yet: if the commit hook
     * is gone, bump now; otherwise the navigation did not commit and the old document's copy is dropped.
     * ASSUMPTION (UNVERIFIED on device): {@code onPageCommitVisible} precedes {@code onPageFinished} for
     * a committed navigation. If it does not, the copy is dropped early and the commit still bumps.
     */
    void onPageLoaded() {
        if (fallbackNavigation) {
            // The page start gave the hold up at once, but the old document stays alive until this one loads and its JS could still launch
            // the SDK in between (a launch has no page token): whatever is watched now was armed by a document that is going away or by
            // this one racing its own load; give it up (main is masked either way, and a healthy page republishes after pageChanged).
            fallbackNavigation = false;
            giveUpStartupHold();
        }
        if (bumpIfCommitLost()) {
            return;
        }
        if (pendingCommit.compareAndSet(true, false)) {
            runtime.secure.dropMainCarryOver();
        }
    }

    /** A10, A21: WebView renderer loss (same hook requirement as {@link #onPageStarted()}); also a new page generation. */
    void onRendererGone() {
        startNewPage();
    }

    // ---- EventEmitter -----------------------------------------------------------------------------

    @Override
    public void emitLifecycle(final String name, final String dataJson, final long run) {
        final Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("name", name);
        payload.put("data", dataJson);
        payload.put("run", run);
        host.notifyListeners(EmitterHub.EVENT_LIFECYCLE, payload);
    }

    @Override
    public void emitDataRequest(final String id, final String type, final long emittedAt, final DataRequestBroker.Placement placement) {
        final Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("id", id);
        payload.put("type", type);
        payload.put("emittedAt", emittedAt);
        payload.put("originX", placement.originX);
        payload.put("originY", placement.originY);
        payload.put("unit", placement.unit);
        payload.put("density", placement.density);
        payload.put("tolerance", placement.tolerance);
        payload.put("decimals", placement.decimals);
        host.notifyListeners(EmitterHub.EVENT_DATA_REQUEST, payload);
    }

    @Override
    public void emitReportHandler(final String handle, final String phase, final String reportId, final String type, final long deadlineMs) {
        final Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("handle", handle);
        payload.put("phase", phase);
        payload.put("reportId", reportId);
        payload.put("type", type);
        payload.put("deadlineMs", deadlineMs);
        host.notifyListeners(EmitterHub.EVENT_REPORT_HANDLER, payload);
    }

    @Override
    public boolean hasListeners(final String event) {
        return host.hasListeners(event);
    }

    // ---- methods ------------------------------------------------------------------------------------

    void setWrapperInfo(final Call call) {
        respond(call, "setWrapperInfo", ops.setWrapperInfo(call.opt("json")));
    }

    void getStatus(final Call call) {
        final Map<String, Object> result = new LinkedHashMap<>();
        final Object[] snapshot = runtime.hub.statusAndRun();
        result.put("status", snapshot[0]);
        result.put("page", runtime.secure.page());
        result.put("run", snapshot[1]);
        call.resolveWith(result);
    }

    void launch(final Context applicationContext, final Call call) {
        ops.launch(applicationContext, call.opt("token"), call.opt("optionsJson"),
                outcome -> respond(call, "launch", outcome));
    }

    void stop(final Call call) {
        ops.stop(outcome -> respond(call, "stop", outcome));
    }

    void deleteCollectedDataOnDevice(final Call call) {
        ops.deleteCollectedData(call.opt("includingIntermediate"), call.opt("includingBundles"),
                outcome -> respond(call, "deleteCollectedData", outcome));
    }

    // ---- data calls (A29) ---------------------------------------------------------------------------

    void setUserIdentifier(final Call call) {
        respond(call, "setUserIdentifier", ops.setUserIdentifier(call.opt("identifier")));
    }

    void getUserIdentifier(final Call call) {
        respond(call, "getUserIdentifier", ops.getUserIdentifier());
    }

    void clearUserIdentifier(final Call call) {
        respond(call, "clearUserIdentifier", ops.clearUserIdentifier());
    }

    void setAttribute(final Call call) {
        respond(call, "setAttribute", ops.setAttribute(call.opt("name"), call.opt("json")));
    }

    void getAttribute(final Call call) {
        respond(call, "getAttribute", ops.getAttribute(call.opt("name")));
    }

    void getAllAttributes(final Call call) {
        respond(call, "getAllAttributes", ops.getAllAttributes());
    }

    void getLaunchOptions(final Call call) {
        respond(call, "getLaunchOptions", ops.getLaunchOptions());
    }

    void getHostLaunchOptions(final Call call) {
        respond(call, "getHostLaunchOptions", ops.getHostLaunchOptions());
    }

    void getBuildTokenFingerprint(final Context applicationContext, final Call call) {
        respond(call, "getBuildTokenFingerprint", ops.getBuildTokenFingerprint(applicationContext));
    }

    void clearAttribute(final Call call) {
        respond(call, "clearAttribute", ops.clearAttribute(call.opt("name")));
    }

    void clearAllAttributes(final Call call) {
        respond(call, "clearAllAttributes", ops.clearAllAttributes());
    }

    void event(final Call call) {
        respond(call, "event", ops.event(call.opt("name"), call.opt("paramsJson")));
    }

    void trace(final Call call) {
        respond(call, "trace", ops.trace(call.opt("name"), call.opt("json")));
    }

    // ---- blackout calls (A34) -----------------------------------------------------------------------

    void startBlackout(final Call call) {
        respond(call, "startBlackout", ops.startBlackout());
    }

    void endBlackout(final Call call) {
        respond(call, "endBlackout", ops.endBlackout());
    }

    void isBlackout(final Call call) {
        respond(call, "isBlackout", ops.isBlackout());
    }

    // ---- view hierarchy (A41) -----------------------------------------------------------------------

    void captureViewHierarchy(final Call call) {
        respond(call, "captureViewHierarchy", ops.captureViewHierarchy());
    }

    // ---- report colors (A49) ------------------------------------------------------------------------

    void setAppearance(final Call call) {
        respond(call, "setAppearance", ops.setAppearance(call.opt("json")));
    }

    void getAppearance(final Call call) {
        respond(call, "getAppearance", ops.getAppearance());
    }

    // ---- error calls (A30) --------------------------------------------------------------------------

    /**
     * A30: both calls leave the plugin thread at once and answer from their own lane, so a slow handled report cannot hold a
     * later one on the unhandled lane (see {@link ExceptionLanes}; since contract A55 the public logUnhandledException uses the handled lane). The answer comes after the SDK call returns, as before; a payload that is not the documented shape
     * answers {@code invalid} at once on the plugin thread, and a valid call the lane refuses (queue full, or closed by a plugin destroy) answers {@code failed}.
     */
    void logException(final Call call) {
        onLane(ops.handledLane(), call, "logException", ops.prepareLogException(call.opt("json")));
    }

    void logUnhandledException(final Call call) {
        onLane(ops.unhandledLane(), call, "logUnhandledException", ops.prepareLogUnhandledException(call.opt("json")));
    }

    private static void onLane(final java.util.concurrent.Executor lane, final Call call, final String operation,
            final BridgeOps.LaneWork work) {
        if (work == null) {
            // Not the documented shape: answered here, before and regardless of the lane's queue.
            respond(call, operation, Outcome.fail(Outcome.Reason.INVALID));
            return;
        }
        try {
            lane.execute(() -> answerFromLane(call, operation, work));
        } catch (final Throwable t) {
            Diag.failure(operation, t.getClass());
            respond(call, operation, Outcome.fail(Outcome.Reason.FAILED));
        }
    }

    /**
     * Runs on a lane thread. Every accepted call is answered, and nothing may escape the thread (it would reach the uncaught handler
     * and take the app down): a task that throws, or an answer that throws, is retried once as {@code failed}.
     */
    private static void answerFromLane(final Call call, final String operation, final BridgeOps.LaneWork work) {
        Outcome outcome;
        try {
            outcome = work.run();
        } catch (final Throwable t) {
            Diag.failure(operation, t.getClass());
            outcome = Outcome.fail(Outcome.Reason.FAILED);
        }
        try {
            respond(call, operation, outcome);
        } catch (final Throwable t) {
            Diag.failure(operation, t.getClass());
            try {
                respond(call, operation, Outcome.fail(Outcome.Reason.FAILED));
            } catch (final Throwable again) {
                Diag.failure(operation, again.getClass());
            }
        }
    }

    void testNativeCrash(final Call call) {
        respond(call, "testNativeCrash", ops.testNativeCrash());
    }

    // ---- report calls (A31) -------------------------------------------------------------------------

    void upload(final Call call) {
        respond(call, "upload", ops.upload(call.opt("summary"), call.opt("description"), call.opt("severity"),
                call.opt("labelsJson"), call.opt("videoIncluded")));
    }

    void showReportDialog(final Call call) {
        ops.showReportDialog(call.opt("summary"), call.opt("description"), call.opt("severity"), call.opt("labelsJson"),
                outcome -> respond(call, "showReportDialog", outcome));
    }

    // ---- notifications (A38) ------------------------------------------------------------------------

    void notify(final Call call) {
        respond(call, "notify", ops.notify(call.opt("title"), call.opt("body"), call.opt("severity"), call.opt("fieldsJson"), call.opt("urgent")));
    }

    // ---- created reports (A37) ----------------------------------------------------------------------

    /** The handle this instance handed out last (handles are never reused), so that its destruction drops only its own report. */
    private volatile String ownedReport;
    /** The reservation this instance made last for a create still waiting for the SDK (0 when none), released if the instance is destroyed first. */
    private volatile int ownedStamp;
    /** Set by {@link #onDestroy}; a create answered or reserved after it is released here (each side sets its field, then reads the other's). */
    private volatile boolean destroyed;

    void createReport(final Call call) {
        if (destroyed) {
            respond(call, "createReport", Outcome.fail(Outcome.Reason.FAILED)); // the page this call came from is gone: no report is asked of the SDK for it
            return;
        }
        final int stamp = ops.reports().create(call.opt("timeToLiveMs"), outcome -> {
            if (outcome.isOk() && outcome.result != null && outcome.result.get("handle") instanceof String) {
                final String handle = (String) outcome.result.get("handle");
                ownedReport = handle;
                if (destroyed) {
                    ops.reports().discard(handle); // destroyed between the SDK's answer and here
                }
            }
            respond(call, "createReport", outcome);
        });
        if (stamp > 0) {
            ownedStamp = stamp; // a refused call (busy, rate limited, invalid) made no reservation: it must not forget the one still waiting
        }
        if (destroyed) {
            ops.reports().releaseReservation(stamp); // destroyed between the reservation and here
        }
    }

    void readReport(final Call call) {
        respond(call, "readReport", ops.reports().read(call.opt("handle")));
    }

    void updateReport(final Call call) {
        respond(call, "updateReport", ops.reports().update(call.opt("handle"), call.opt("json")));
    }

    void addAttachment(final Call call) {
        respond(call, "addAttachment", ops.reports().addAttachment(call.opt("handle"), call.opt("name"), call.opt("data"), call.opt("path")));
    }

    void uploadReport(final Call call) {
        ops.reports().upload(call.opt("handle"), outcome -> respond(call, "uploadReport", outcome));
    }

    void discardReport(final Call call) {
        respond(call, "discardReport", ops.reports().discard(call.opt("handle")));
    }

    // ---- report handler (A52) -----------------------------------------------------------------------

    void setReportHandler(final Call call) {
        respond(call, "setReportHandler", ops.setReportHandler(call.opt("before"), call.opt("after")));
    }

    void completeReportHandler(final Call call) {
        respond(call, "completeReportHandler", ops.completeReportHandler(call.opt("handle"), call.opt("failed")));
    }

    // ---- performance spans (A40) --------------------------------------------------------------------

    void startTransaction(final Call call) {
        respond(call, "startTransaction", ops.spans().startTransaction(this, call.opt("name"), call.opt("operation"), call.opt("attributesJson")));
    }

    void startChildSpan(final Call call) {
        respond(call, "startChildSpan", ops.spans().startChild(call.opt("handle"), call.opt("operation"), call.opt("description")));
    }

    void updateSpan(final Call call) {
        respond(call, "updateSpan", ops.spans().update(call.opt("handle"), call.opt("json")));
    }

    void finishSpan(final Call call) {
        respond(call, "finishSpan", ops.spans().finish(call.opt("handle"), call.opt("status")));
    }

    void channelLog(final Call call) {
        respond(call, "channelLog", ops.channel().log(call.opt("tag"), call.opt("message"), call.opt("level"),
                call.opt("source"), call.opt("timestamp")));
    }

    void channelNetworkEvent(final Call call) {
        respond(call, "channelNetworkEvent", ops.channel().networkEvent(call.opt("json")));
    }

    void channelBreadcrumb(final Call call) {
        // A3: a requiresFiltering field, if a caller still sends one, is never read.
        respond(call, "channelBreadcrumb", ops.channel().breadcrumb(call.opt("json")));
    }

    void channelNow(final Call call) {
        final Outcome outcome = ops.channel().now();
        if (outcome.isOk()) {
            final Map<String, Object> result = new LinkedHashMap<>();
            result.put("ms", outcome.ms);
            call.resolveWith(result);
        } else {
            respond(call, "channelNow", outcome);
        }
    }

    void dataReply(final Call call) {
        respond(call, "dataReply", ops.dataReply(call.opt("id"), call.opt("hasPayload"), call.opt("payload")));
    }

    void publishSecureRectangles(final Call call) {
        bumpIfCommitLost();
        final Outcome outcome = ops.publishSecureRectangles(call.opt("json"));
        respond(call, "publishSecureRectangles", outcome);
        if (outcome.staleMain) {
            // A26: main is already marked unknown; tell the CURRENT page so it republishes without
            // depending on the stale sender. A stale non-main publish emits nothing.
            emitPageChanged(runtime.secure.page());
        }
    }

    void releaseSecureSurface(final Call call) {
        respond(call, "releaseSecureSurface", ops.releaseSecureSurface(call.opt("surface"), call.opt("page")));
    }

    void wrapperReady(final Call call) {
        if (Boolean.TRUE.equals(call.opt("failed"))) {
            // The JS launch failed and the SDK could not be stopped (A15 addendum): give the hold up; a no-op, answered ok, when it is not watched.
            giveUpStartupHold();
            respond(call, "wrapperReady", Outcome.ok());
            return;
        }
        respond(call, "wrapperReady", ops.wrapperReady());
    }

    /**
     * Gives the Android startup hold up (A15 addendum) for a trigger that is not itself a new page generation. The give-up bumps the page
     * generation and announces it (A22), so a page that is still alive learns that main was masked and republishes; a healthy page that
     * was given up on by mistake therefore unmasks itself.
     */
    private void giveUpStartupHold() {
        final int page = runtime.abandonStartupHold(true);
        if (page > 0) {
            emitPageChanged(page);
        }
    }

    private static void respond(final Call call, final String operation, final Outcome outcome) {
        if (outcome.isOk()) {
            if (outcome.result != null) {
                call.resolveWith(outcome.result);
            } else {
                call.resolve();
            }
        } else {
            call.rejectCode(Outcome.code(operation, outcome.reason));
        }
    }
}
