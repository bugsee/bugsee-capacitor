package com.bugsee.capacitor;

import android.util.Log;

/**
 * The only place that writes to the log. A log line names the operation, or the operation and
 * the exception CLASS; never a native message, a user value, a path or a stack trace
 *. The source scanner test enforces that no other file touches android.util.Log
 * and that a caught exception reaches here only as {@code e.getClass()}.
 */
final class Diag {
    private static final String TAG = "BugseeCapacitor";

    private Diag() {}

    static void note(final String operation) {
        try {
            Log.w(TAG, operation);
        } catch (final Throwable ignored) {
            // Logging must never take the caller down.
        }
    }

    static void failure(final String operation, final Class<?> exceptionClass) {
        try {
            Log.w(TAG, operation + ": " + (exceptionClass == null ? "unknown" : exceptionClass.getName()));
        } catch (final Throwable ignored) {
            // Logging must never take the caller down.
        }
    }
}
