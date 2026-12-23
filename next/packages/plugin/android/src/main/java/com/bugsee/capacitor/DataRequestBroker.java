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
    private final ConcurrentHashMap<String, DataRequestResultCallback> pending = new ConcurrentHashMap<>();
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
        this.hub = hub;
        this.placements = placements;
        this.deadlineMs = deadlineMs;
        this.clock = clock;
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
                    pending.put(id, callback);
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
        final DataRequestResultCallback callback = pending.remove(id);
        if (callback != null) {
            answer(callback, hasPayload ? payload : null);
        }
    }

    int pendingCount() {
        return pending.size();
    }

    private void expire(final String id) {
        final DataRequestResultCallback callback = pending.remove(id);
        if (callback != null) {
            answer(callback, null);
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
