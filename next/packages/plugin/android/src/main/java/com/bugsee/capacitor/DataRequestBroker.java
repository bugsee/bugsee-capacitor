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
 */
final class DataRequestBroker {
    static final long DEADLINE_MS = 450L;
    static final int MAX_PENDING = 32;

    private final EmitterHub hub;
    private final long deadlineMs;
    private final ConcurrentHashMap<String, DataRequestResultCallback> pending = new ConcurrentHashMap<>();
    private final AtomicLong sequence = new AtomicLong();
    private final Object timerLock = new Object();
    private ScheduledExecutorService timer;

    DataRequestBroker(final EmitterHub hub) {
        this(hub, DEADLINE_MS);
    }

    DataRequestBroker(final EmitterHub hub, final long deadlineMs) {
        this.hub = hub;
        this.deadlineMs = deadlineMs;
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
            final String id = "d" + sequence.incrementAndGet();
            pending.put(id, callback);
            try {
                timer().schedule(() -> expire(id), deadlineMs, TimeUnit.MILLISECONDS);
            } catch (final Throwable t) {
                Diag.failure("dataRequest.timer", t.getClass());
                expire(id);
                return;
            }
            if (!hub.dataRequest(id, type)) {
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
