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
 * therefore each get their own single thread and a bounded queue: a backlog of handled reports never delays one on the unhandled lane (since contract A55 that lane serves only the global capture after setGlobalErrorsAsCrash(true); the public logUnhandledException files through the handled lane), and
 * each lane keeps its own call order. A full queue refuses the call (the caller answers {@code failed}) instead of growing
 * without bound. A {@code stop} of the SDK ends the run the queued reports belong to: those not yet started are answered {@code stale}
 * and not filed (see {@code BridgeOps}). Destroying a plugin instance stops that instance sending to them; the reports it already queued are still filed.
 */
final class ExceptionLanes {
    /** Handled reports queued behind the one being filed; the JS layer does not throttle the customer's own calls (global capture, 10 per 60 s, files through this lane by default). */
    static final int HANDLED_CAPACITY = 64;
    /** Unhandled (crash-type) reports; since contract A55 only the global capture after setGlobalErrorsAsCrash(true) files here, throttled in JS to 10 per 60 s, a bound on what is sent per window, not on what is outstanding (the customer's own logUnhandledException goes through the handled lane). */
    static final int UNHANDLED_CAPACITY = 32;

    /**
     * Process-wide, like the SDK they feed: a plugin destroyed and rebuilt (activity recreation) keeps one thread per lane, so the
     * reports of the old instance still run, in order, ahead of the new instance's. A plugin instance that is destroyed stops
     * sending to them (see {@code BridgeOps.closeErrorLanes}); the daemon thread is started on first use and lives with the process.
     */
    static final Executor HANDLED = lane("bugsee-capacitor-exceptions", HANDLED_CAPACITY);
    static final Executor UNHANDLED = lane("bugsee-capacitor-fatal", UNHANDLED_CAPACITY);

    private ExceptionLanes() {}

    /** One daemon thread (started on first use, never keeps the process alive); a full queue throws RejectedExecutionException. */
    static Executor lane(final String name, final int capacity) {
        return new ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS, new ArrayBlockingQueue<>(capacity), runnable -> {
            final Thread thread = new Thread(runnable, name);
            thread.setDaemon(true);
            return thread;
        }, new ThreadPoolExecutor.AbortPolicy());
    }
}
