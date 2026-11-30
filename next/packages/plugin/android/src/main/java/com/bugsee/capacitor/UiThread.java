package com.bugsee.capacitor;

/** The UI thread, as a seam so the sampling logic is unit-testable on a JVM. */
interface UiThread {
    boolean isCurrent();

    void post(Runnable task);

    /** Monotonic milliseconds, for the re-sample throttle. */
    long nowMs();
}
