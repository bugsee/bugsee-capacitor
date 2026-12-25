package com.bugsee.capacitor;

import com.bugsee.library.contracts.reporting.Attachment;
import com.bugsee.library.contracts.reporting.Report;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/**
 * The SDK's report-handler callbacks (A52): asks JS to run the app's handler on a live report, completes the SDK's callback EXACTLY ONCE and
 * never blocks it.
 *
 * <p>Whatever the path, a handler that cannot be run to its end (it threw or rejected, missed the deadline, JS could not be reached, the SDK
 * does not wait for the callback, the page that set it is gone) leaves the report uploaded with its video and attachments removed
 * ({@link #strip}): the report is kept with its video and attachments removed, as a best effort (text, attributes, screenshots, logs and events are not touched). With no handler for the phase nothing is run and nothing
 * is changed.
 *
 * <p>Every edit JS makes holds the delivery's monitor while it checks that the delivery is live and applies the change, and the deadline (or JS,
 * or a page start) flips {@code done} under the same monitor, so an edit that was reported as applied landed before the SDK's completion ran. The
 * monitor covers only the report's own setters; the SDK's completion, JS and the scheduler are called outside it.
 */
final class ReportHandlerPipeline {
    /** The SDK's default per-callback wait (the {@code config.report-handler-callback-timeout} option, seconds), and the margin kept under it. */
    static final long SDK_DEFAULT_TIMEOUT_MS = 30_000L;
    static final long LIVE_DEADLINE_MS = 20_000L;
    static final long MAX_MARGIN_MS = 10_000L;
    /** Under this a round trip to JS cannot reliably fit: the handler is not asked. */
    static final long MIN_USEFUL_DEADLINE_MS = 1_000L;
    /**
     * What the option reads as when it is present but is neither a number nor numeric text: the SDK may wait less than native assumes, so native
     * takes a short window ({@link #UNPARSEABLE_DEADLINE_MS}) instead of the default.
     */
    static final Integer OPTION_UNPARSEABLE = Integer.MIN_VALUE;
    static final long UNPARSEABLE_DEADLINE_MS = 2_000L;
    static final int MAX_PENDING = 16;
    /** How many reports whose before phase failed are remembered, so the after phase strips again without asking. */
    static final int FAILED_MEMORY = 64;
    /** The thread the SDK waits for a callback on (the Flutter and React Native wrappers identify the waited-for path the same way). */
    static final String LIVE_HANDLER_THREAD = "BugseeReportHandlerThread";
    static final String HANDLE_PREFIX = "rh-";
    /**
     * The SDK runs its callbacks one at a time and counts the time a callback waits in the line against that callback's own bound, so a delivery that
     * follows another straight away has less of the window than a fresh one. Deliveries closer together than this are one run of the line.
     */
    static final long CHAIN_GAP_MS = 2_000L;
    /**
     * A run of the line whose last delivery was answered in time is counted for at most this long: a longer burst of back-to-back deliveries starts
     * a new run, so a late report of a burst is not left under the minimum window for time it did not spend waiting. A run whose last delivery
     * failed (the deadline, a page start) is not cut: the next one really did wait behind a hung one.
     */
    static final long MAX_CHAIN_MS = 10_000L;
    /** How long after a JS {@code launch} the page has to call {@code setReportHandler} before a handler kept from the run before is dropped. */
    static final long LAUNCH_GRACE_MS = 10_000L;

    /** A monotonic clock in milliseconds. */
    interface Clock {
        long nowMs();
    }

    /** Sends the event to JS; false when nobody listens or the send threw. */
    interface Emitter {
        boolean emit(String handle, String phase, String reportId, String type, long deadlineMs);
    }

    /** The SDK's per-callback timeout in seconds, or null when it cannot be read. */
    interface OptionSeconds {
        Integer read();
    }

    interface Page {
        int current();
    }

    /** One change to a live report. */
    interface Work {
        Outcome run(Report report);
    }

    private static final class Handle {
        final String id;
        final String reportId;
        final Report report;
        final Runnable completion;
        volatile Runnable cancelTimer;
        /** Flipped only while holding this monitor; whoever flips it runs the completion (after releasing it). */
        boolean done;

        Handle(final String id, final String reportId, final Report report, final Runnable completion) {
            this.id = id;
            this.reportId = reportId;
            this.report = report;
            this.completion = completion;
        }
    }

    private final ReportHandlerState state;
    private final Page page;
    private volatile Emitter emitter;
    private final BridgeOps.Scheduler scheduler;
    private volatile OptionSeconds option = () -> null;
    private final ConcurrentHashMap<String, Handle> handles = new ConcurrentHashMap<>();
    private final AtomicLong counter = new AtomicLong();
    private final LinkedHashSet<String> failedReports = new LinkedHashSet<>();
    private volatile Clock clock = () -> System.nanoTime() / 1_000_000L;
    private final Object chainLock = new Object();
    private long chainStart;
    private long lastEnd;
    private boolean ended;
    private boolean lastFailed;
    private String lastReportId = "";

    ReportHandlerPipeline(final ReportHandlerState state, final Page page, final Emitter emitter, final BridgeOps.Scheduler scheduler) {
        this.state = state;
        this.page = page;
        this.emitter = emitter;
        this.scheduler = scheduler;
    }

    ReportHandlerState state() {
        return state;
    }

    void setClock(final Clock source) {
        clock = source;
    }

    void setOptionSeconds(final OptionSeconds source) {
        option = source == null ? () -> null : source;
    }

    // ---- what the plugin methods call -----------------------------------------------------------------

    /** {@code setReportHandler}: the phases of the handler on the current page. */
    void setPhases(final boolean before, final boolean after) {
        state.set((before ? ReportHandlerState.BEFORE : 0) | (after ? ReportHandlerState.AFTER : 0), page.current());
    }

    /**
     * A JS {@code launch}: the page has {@link #LAUNCH_GRACE_MS} to set its handler; a handler kept from the run before is dropped after that when it
     * did not. Until then reports are stripped (a recovered report made at launch is the one this protects).
     */
    void jsLaunch() {
        final int launchPage = page.current();
        final int sets = state.setCount();
        try {
            scheduler.schedule(() -> state.clearUnless(launchPage, sets), LAUNCH_GRACE_MS);
        } catch (final Throwable t) {
            Diag.failure("reportHandler.timer", t.getClass());
            state.clearUnless(launchPage, sets);
        }
    }

    /** {@code completeReportHandler}: JS is done. A handle that is gone (the deadline passed) is ignored. */
    void complete(final String handleId, final boolean failed) {
        final Handle handle = handles.get(handleId);
        if (handle != null) {
            finish(handle, failed);
        }
    }

    /** A page start or renderer loss: the old page's JS can no longer answer, so every delivery in flight ends as a failed one. */
    void pageStarted() {
        for (final Handle handle : new ArrayList<>(handles.values())) {
            finish(handle, true);
        }
    }

    static boolean isHandle(final String id) {
        return id != null && id.startsWith(HANDLE_PREFIX);
    }

    /** Runs {@code work} on the live report of {@code handleId} under its monitor; null when the handle is not live. */
    Outcome apply(final String handleId, final Work work) {
        final Handle handle = handleId == null ? null : handles.get(handleId);
        if (handle == null) {
            return null;
        }
        synchronized (handle) {
            if (handle.done) {
                return null;
            }
            return work.run(handle.report);
        }
    }

    boolean isLive(final String handleId) {
        final Handle handle = handleId == null ? null : handles.get(handleId);
        if (handle == null) {
            return false;
        }
        synchronized (handle) {
            return !handle.done;
        }
    }

    int pendingCount() {
        return handles.size();
    }

    // ---- the SDK's callback ----------------------------------------------------------------------------

    /**
     * The SDK's entry point: returns promptly, never throws, and arranges for {@code completion} to run exactly once.
     *
     * @param threadName the calling thread's name: the SDK waits for the completion only on {@link #LIVE_HANDLER_THREAD}
     */
    void dispatch(final boolean after, final Report report, final boolean isTerminating, final Runnable completion, final String threadName) {
        final AtomicBoolean once = new AtomicBoolean();
        final Runnable guarded = () -> {
            if (completion != null && once.compareAndSet(false, true)) {
                try {
                    completion.run();
                } catch (final Throwable t) {
                    Diag.failure("reportHandler.complete", t.getClass());
                }
            }
        };
        try {
            route(after, report, isTerminating, guarded, threadName);
        } catch (final Throwable t) {
            // Whatever went wrong, the SDK must not wait for us, and a handler that was meant to redact must not be skipped silently.
            Diag.failure("reportHandler.dispatch", t.getClass());
            if (report != null && state.phases() != 0) {
                stripAndRemember(report, safeId(report));
            }
            guarded.run();
        }
    }

    private void route(final boolean after, final Report report, final boolean isTerminating, final Runnable completion, final String threadName) {
        final int wanted = after ? ReportHandlerState.AFTER : ReportHandlerState.BEFORE;
        // Nothing is read from the report while no handler is set: the report is the SDK's, and untouched.
        final int phases = state.phases(); // one reading per callback: it may wait for the file of the run before
        if (report == null || (phases == 0 && !hasMemory())) {
            completion.run();
            return;
        }
        final String reportId = safeId(report);
        if (remembered(reportId)) {
            // A report that was stripped stays stripped through its other phase, whether or not that phase has a handler.
            strip(report);
            completion.run();
            return;
        }
        if ((phases & wanted) == 0) {
            completion.run(); // no handler for this phase: pass through
            return;
        }
        final int admittedPage = page.current(); // read before the registration is checked: a page start after this is seen below
        if (isTerminating || !LIVE_HANDLER_THREAD.equals(threadName) || !state.registeredOn(admittedPage)) {
            stripAndRemember(report, reportId);
            completion.run();
            return;
        }
        final long deadlineMs = remainingMs(liveDeadlineMs(readSeconds()), reportId, after);
        if (deadlineMs < MIN_USEFUL_DEADLINE_MS || handles.size() >= MAX_PENDING) {
            stripAndRemember(report, reportId);
            completion.run();
            return;
        }
        final String id = HANDLE_PREFIX + counter.incrementAndGet();
        final Handle handle = new Handle(id, reportId, report, completion);
        handles.put(id, handle);
        if (page.current() != admittedPage) {
            // The page started between the check and the publication: the sweep of that page start may have missed this handle, and the page
            // that would answer is a different one. The bump precedes the sweep, so either the sweep saw the handle or this does see the bump.
            finish(handle, true);
            return;
        }
        try {
            handle.cancelTimer = scheduler.schedule(() -> finish(handle, true), deadlineMs);
        } catch (final Throwable t) {
            Diag.failure("reportHandler.timer", t.getClass());
            finish(handle, true);
            return;
        }
        if (!isLive(id)) {
            return; // the deadline (or a page start) already ended it
        }
        boolean sent;
        try {
            sent = emitter.emit(id, after ? "after" : "before", reportId, typeOf(report), deadlineMs);
        } catch (final Throwable t) {
            Diag.failure("reportHandler.emit", t.getClass());
            sent = false;
        }
        if (!sent) {
            finish(handle, true);
        }
    }

    /** Ends a delivery once. {@code failed} strips the report first, under the monitor, so no edit can follow the strip. */
    private void finish(final Handle handle, final boolean failed) {
        synchronized (handle) {
            if (handle.done) {
                return;
            }
            handle.done = true;
            if (failed) {
                strip(handle.report);
            }
        }
        handles.remove(handle.id, handle);
        final Runnable cancel = handle.cancelTimer;
        if (cancel != null) {
            try {
                cancel.run();
            } catch (final Throwable t) {
                Diag.failure("reportHandler.timer", t.getClass());
            }
        }
        if (failed) {
            remember(handle.reportId);
        }
        synchronized (chainLock) {
            ended = true;
            lastEnd = clock.nowMs();
            lastFailed = failed;
            lastReportId = handle.reportId;
        }
        handle.completion.run();
    }

    /**
     * What is left of {@code windowMs} for a delivery that starts now, counting from the start of the run of the line it belongs to. The after
     * phase of the report whose delivery just ended did not exist yet while that one ran, so it cannot have waited behind it: it starts a window.
     */
    private long remainingMs(final long windowMs, final String reportId, final boolean after) {
        final long now = clock.nowMs();
        synchronized (chainLock) {
            final boolean ownAfter = after && ended && !reportId.isEmpty() && reportId.equals(lastReportId);
            if (handles.isEmpty() && (!ended || ownAfter || now - lastEnd >= CHAIN_GAP_MS || (!lastFailed && now - chainStart >= MAX_CHAIN_MS))) {
                chainStart = now;
            }
            return windowMs - (now - chainStart);
        }
    }

    /** A report that is stripped without being asked about is remembered too: its after phase is not offered to JS either. */
    private void stripAndRemember(final Report report, final String reportId) {
        strip(report);
        remember(reportId);
    }

    private boolean hasMemory() {
        synchronized (failedReports) {
            return !failedReports.isEmpty();
        }
    }

    private boolean remembered(final String reportId) {
        if (reportId.isEmpty()) {
            return false;
        }
        synchronized (failedReports) {
            return failedReports.contains(reportId);
        }
    }

    private void remember(final String reportId) {
        if (reportId.isEmpty()) {
            return;
        }
        synchronized (failedReports) {
            failedReports.remove(reportId);
            failedReports.add(reportId);
            while (failedReports.size() > FAILED_MEMORY) {
                failedReports.remove(failedReports.iterator().next());
            }
        }
    }

    // ---- the strip -------------------------------------------------------------------------------------

    /**
     * Leaves the captured video and every attachment out of the report (owner decision 2026-12-23). Public SDK API:
     * {@code Report.setVideoIncluded(false)} and {@code Report.clearAttachments()}. Each step is tried even if the other fails and is read back; a
     * step that throws or does not hold is one diagnostic (a class, never a value). There is no public way to drop a report from a handler.
     *
     * @return true when both steps held
     */
    static boolean strip(final Report report) {
        boolean held = true;
        try {
            report.setVideoIncluded(false);
            if (report.isVideoIncluded()) {
                held = false;
                Diag.failure("reportHandler.stripVideo", IllegalStateException.class);
            }
        } catch (final Throwable t) {
            held = false;
            Diag.failure("reportHandler.stripVideo", t.getClass());
        }
        try {
            report.clearAttachments();
            final List<Attachment> left = report.getAttachments();
            if (left != null && !left.isEmpty()) {
                held = false;
                Diag.failure("reportHandler.stripAttachments", IllegalStateException.class);
            }
        } catch (final Throwable t) {
            held = false;
            Diag.failure("reportHandler.stripAttachments", t.getClass());
        }
        return held;
    }

    // ---- deadlines -------------------------------------------------------------------------------------

    private Integer readSeconds() {
        try {
            return option.read();
        } catch (final Throwable t) {
            Diag.failure("reportHandler.option", t.getClass());
            return null;
        }
    }

    /** The margin kept under an SDK budget: a third of it, at most {@link #MAX_MARGIN_MS}. */
    static long marginMs(final long sdkMs) {
        return Math.min(MAX_MARGIN_MS, sdkMs / 3L);
    }

    /**
     * Native's deadline for the SDK's option (seconds). Absent or unreadable, 0 (the SDK's per-callback timer is off) and negative mean the default; {@link #OPTION_UNPARSEABLE} (present, not a number) is a short window;
     * otherwise the option less its margin, never more than {@link #LIVE_DEADLINE_MS}.
     */
    static long liveDeadlineMs(final Integer optionSeconds) {
        if (optionSeconds != null && optionSeconds.equals(OPTION_UNPARSEABLE)) {
            return UNPARSEABLE_DEADLINE_MS;
        }
        if (optionSeconds == null || optionSeconds <= 0) {
            return LIVE_DEADLINE_MS;
        }
        final long sdkMs = optionSeconds * 1000L;
        return Math.min(LIVE_DEADLINE_MS, sdkMs - marginMs(sdkMs));
    }

    // ---- what JS is told -------------------------------------------------------------------------------

    private static String safeId(final Report report) {
        try {
            final String id = report.getId();
            return id == null ? "" : id;
        } catch (final Throwable t) {
            Diag.failure("reportHandler.id", t.getClass());
            return "";
        }
    }

    static String typeOf(final Report report) {
        try {
            final com.bugsee.library.contracts.options.IssueType type = report.getType();
            if (type == com.bugsee.library.contracts.options.IssueType.Bug) {
                return "bug";
            }
            if (type == com.bugsee.library.contracts.options.IssueType.Crash) {
                return "crash";
            }
            if (type == com.bugsee.library.contracts.options.IssueType.Error) {
                return "error";
            }
        } catch (final Throwable t) {
            Diag.failure("reportHandler.type", t.getClass());
        }
        return "unknown";
    }
}
