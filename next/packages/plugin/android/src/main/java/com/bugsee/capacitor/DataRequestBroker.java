package com.bugsee.capacitor;

import com.bugsee.library.contracts.common.DataRequestResultCallback;
import com.bugsee.library.contracts.internal.DataRequestTypes;

import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Data requests. We never block the caller and never wait on main for JS. The request goes to JS as
 * a {@code dataRequest} event, JS answers with {@code dataReply}, and a deadline timer started at
 * request time answers null if JS does not. The SDK's own budget is 500 ms
 * ({@link DataRequestTypes#VIEW_HIERARCHY_TIMEOUT_MS}); we answer inside 450 ms. A request is
 * answered exactly once: whoever removes the id from the table owns the answer.
 *
 * <p>The event carries the wall clock at request time (JS measures its own deadline from it) and where the web
 * view sits ({@link Placement}, A41). With no placement (the surface is unbound or was never sampled) the
 * request is answered null at once and nothing is emitted: JS would only be able to place boxes wrongly.
 *
 * <p>A request is also bound to the page generation (A21) it was placed under: a reply that arrives after the generation moved (a new
 * page start or renderer loss, which is also what a replaced web view's first page start is, when the page-start hook is installed; on Android in commit mode the bump is at the document commit, so a reply made by the new document before its commit is not caught) is
 * answered null, because the placement was sampled from the earlier page or view and the tree would sit in the wrong place.
 */
final class DataRequestBroker {
    static final long DEADLINE_MS = 450L;
    static final int MAX_PENDING = 32;

    /**
     * Where the web view's viewport sits, in the SDK's unit (Android: physical pixels, screen space), as of the latest UI-thread
     * sample (A9). {@code density} is the display's physical pixels per CSS pixel; JS's {@code devicePixelRatio} must be within
     * {@code tolerance} of it (as a ratio) or JS answers nothing. Immutable.
     */
    static final class Placement {
        final int originX;
        final int originY;
        /** SDK units per device pixel: 1 on Android. */
        final double unit;
        final double density;
        final double tolerance;
        /** Digits boxes are rounded outward to: whole pixels on Android. */
        final int decimals;

        Placement(final int originX, final int originY, final double unit, final double density, final double tolerance, final int decimals) {
            this.originX = originX;
            this.originY = originY;
            this.unit = unit;
            this.density = density;
            this.tolerance = tolerance;
            this.decimals = decimals;
        }
    }

    /** The current placement, or null when it is not known (fail closed). Any thread; must not block. */
    interface PlacementSource {
        Placement current();
    }

    /** The current page generation (A21). Any thread; must not block for long. */
    interface PageSource {
        int current();
    }

    /** Wall clock, as a seam for tests. */
    interface Clock {
        long wallMillis();
    }

    /** The placement of the {@code main} surface from the environment's latest sample; null when there is none or it is not usable. Never throws. */
    static PlacementSource mainSurface(final DisplayEnvironment environment) {
        return () -> {
            try {
                environment.requestResample();
                final DisplayEnvironment.SurfaceSample sample = environment.surfaceSample(SecureRectangleStore.MAIN_SURFACE);
                if (sample == null || !(sample.density > 0.0) || Double.isInfinite(sample.density) || sample.width <= 0 || sample.height <= 0) {
                    return null;
                }
                return new Placement(sample.x, sample.y, 1.0, sample.density, SecureRectangleStore.DENSITY_TOLERANCE, 0);
            } catch (final Throwable t) {
                Diag.failure("dataRequest.placement", t.getClass());
                return null;
            }
        };
    }

    private final EmitterHub hub;
    private final PlacementSource placements;
    private final Clock clock;
    private final long deadlineMs;
    private final PageSource page;
    private final ConcurrentHashMap<String, Pending> pending = new ConcurrentHashMap<>();
    private final AtomicLong sequence = new AtomicLong();
    private final Object timerLock = new Object();
    private ScheduledExecutorService timer;

    DataRequestBroker(final EmitterHub hub, final PlacementSource placements) {
        this(hub, placements, DEADLINE_MS);
    }

    DataRequestBroker(final EmitterHub hub, final PlacementSource placements, final long deadlineMs) {
        this(hub, placements, deadlineMs, System::currentTimeMillis);
    }

    DataRequestBroker(final EmitterHub hub, final PlacementSource placements, final long deadlineMs, final Clock clock) {
        this(hub, placements, deadlineMs, clock, () -> 0);
    }

    /** {@code page}: the current page generation (any thread, must not block for long); a reply is only taken while it is what it was at request time. */
    DataRequestBroker(final EmitterHub hub, final PlacementSource placements, final long deadlineMs, final Clock clock, final PageSource page) {
        this.page = page;
        this.hub = hub;
        this.placements = placements;
        this.deadlineMs = deadlineMs;
        this.clock = clock;
    }

    /** A request waiting for JS: the SDK's callback and the page generation the request was placed under. */
    private static final class Pending {
        final DataRequestResultCallback callback;
        final int page;

        Pending(final DataRequestResultCallback callback, final int page) {
            this.callback = callback;
            this.page = page;
        }
    }

    /** The page generation, or -1 when it cannot be read (the request is then answered null at once). */
    private int currentPage() {
        try {
            return page.current();
        } catch (final Throwable t) {
            Diag.failure("dataRequest.page", t.getClass());
            return -1;
        }
    }

    /** Never throws; always answers (now, via JS, or at the deadline). */
    void request(final String type, final DataRequestResultCallback callback) {
        if (callback == null) {
            return;
        }
        try {
            // The only flow the SDK has is the view hierarchy. Anything else is null,
            // without involving JS (bridge contract).
            if (!DataRequestTypes.VIEW_HIERARCHY.equals(type) || pending.size() >= MAX_PENDING) {
                answer(callback, null);
                return;
            }
            if (!hub.hasDataRequestListener()) {
                // Nobody to ask: no need to wake the UI thread for a sample either.
                answer(callback, null);
                return;
            }
            final long emittedAt = clock.wallMillis();
            // Read BEFORE the placement is read: a page change in between is then seen at reply time (conservative).
            final int placedUnder = currentPage();
            if (placedUnder == -1) {
                answer(callback, null); // the generation cannot be read: the reply could never be trusted, so JS is not asked to walk the page
                return;
            }
            final Placement placement = placements.current();
            if (placement == null) {
                answer(callback, null);
                return;
            }
            final String id = "d" + sequence.incrementAndGet();
            final boolean full;
            synchronized (pending) {
                // Checked and inserted together, so concurrent requests cannot overshoot the cap.
                full = pending.size() >= MAX_PENDING;
                if (!full) {
                    pending.put(id, new Pending(callback, placedUnder));
                }
            }
            if (full) {
                answer(callback, null); // outside the monitor: the SDK's callback never runs under the broker's lock
                return;
            }
            try {
                timer().schedule(() -> expire(id), deadlineMs, TimeUnit.MILLISECONDS);
            } catch (final Throwable t) {
                Diag.failure("dataRequest.timer", t.getClass());
                expire(id);
                return;
            }
            if (!hub.dataRequest(id, type, emittedAt, placement)) {
                expire(id);
            }
        } catch (final Throwable t) {
            Diag.failure("requestData", t.getClass());
            answer(callback, null);
        }
    }

    /** JS reply. A reply for an unknown or expired id is discarded. */
    void reply(final String id, final boolean hasPayload, final String payload) {
        // The generation is read BEFORE the id is claimed: the read can wait for the store's lock (a page change in progress), and until the
        // id is claimed the deadline timer can still answer, so a slow read can never leave the SDK without its answer.
        final int now = currentPage();
        final Pending entry = pending.remove(id);
        if (entry != null) {
            // A page change since the request was placed: the boxes would land where the earlier page or view was.
            final boolean samePage = now == entry.page;
            answer(entry.callback, hasPayload && samePage ? payload : null);
        }
    }

    int pendingCount() {
        return pending.size();
    }

    private void expire(final String id) {
        final Pending entry = pending.remove(id);
        if (entry != null) {
            answer(entry.callback, null);
        }
    }

    private static void answer(final DataRequestResultCallback callback, final String value) {
        try {
            callback.onResult(value);
        } catch (final Throwable t) {
            Diag.failure("requestData.answer", t.getClass());
        }
    }

    private ScheduledExecutorService timer() {
        synchronized (timerLock) {
            if (timer == null) {
                final ScheduledThreadPoolExecutor executor = new ScheduledThreadPoolExecutor(1, runnable -> {
                    final Thread thread = new Thread(runnable, "bugsee-capacitor-data-deadline");
                    thread.setDaemon(true);
                    return thread;
                });
                executor.setRemoveOnCancelPolicy(true);
                timer = executor;
            }
            return timer;
        }
    }
}
