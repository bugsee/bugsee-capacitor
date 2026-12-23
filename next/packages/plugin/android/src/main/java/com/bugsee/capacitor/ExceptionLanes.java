package com.bugsee.capacitor;

import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Executor;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/**
 * Where {@code logException} and {@code logUnhandledException} reach the SDK.
 *
 * <p>The SDK call files the report on the caller's thread and its duration is not bounded here. Capacitor runs every plugin call on
 * one serial thread, so on that thread a report that takes a while would hold every later call, a fatal one included. Handled and unhandled reports
 * therefore each get their own single thread and a bounded queue: a backlog of handled reports never delays an unhandled one, and
 * each lane keeps its own call order. A full queue refuses the call (the caller answers {@code failed}) instead of growing
 * without bound. A {@code stop} of the SDK ends the run the queued reports belong to: those not yet started are answered {@code stale}
 * and not filed (see {@code BridgeOps}). Destroying the plugin closes the lanes (see {@link #close}).
 */
final class ExceptionLanes {
    /** Handled reports queued behind the one being filed; the JS layer does not throttle them. */
    static final int HANDLED_CAPACITY = 64;
    /** Unhandled reports; global capture is throttled in JS to 10 per second, but the customer's own calls are not, so it is a bound, not a promise. */
    static final int UNHANDLED_CAPACITY = 32;

    private ExceptionLanes() {}

    /** The lane for handled reports; one per plugin instance, closed with it (see {@link #close}). */
    static Executor handled() {
        return lane("bugsee-capacitor-exceptions", HANDLED_CAPACITY);
    }

    /** The lane for unhandled reports; one per plugin instance, closed with it (see {@link #close}). */
    static Executor unhandled() {
        return lane("bugsee-capacitor-fatal", UNHANDLED_CAPACITY);
    }

    /**
     * Plugin destroy: the lane takes no new call (a later one is refused, so its caller answers {@code failed}) and its thread ends once
     * the reports already accepted are filed. Those are not dropped: the SDK outlives the plugin (a recreated activity builds a new plugin
     * and new lanes), the report is still true, and its answer goes to a page that is gone, which does nothing. Safe to call twice;
     * a lane that is not one of ours (the harness runs inline) is left alone.
     */
    static void close(final Executor lane) {
        if (lane instanceof ThreadPoolExecutor) {
            ((ThreadPoolExecutor) lane).shutdown();
        }
    }

    /** One daemon thread (started on first use, never keeps the process alive); a full queue throws RejectedExecutionException. */
    static Executor lane(final String name, final int capacity) {
        return new ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS, new ArrayBlockingQueue<>(capacity), runnable -> {
            final Thread thread = new Thread(runnable, name);
            thread.setDaemon(true);
            return thread;
        }, new ThreadPoolExecutor.AbortPolicy());
    }
}
