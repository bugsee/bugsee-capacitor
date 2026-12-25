package com.bugsee.capacitor;

/**
 * Result of a bridge operation. A reject carries a stable code only: {@code bugsee.<op>.<reason>}
 * (bridge contract). Nothing from a native exception or a user value is stored here.
 */
final class Outcome {
    enum Reason {
        INVALID("invalid"),
        UNAVAILABLE("unavailable"),
        FAILED("failed"),
        /** A publish carrying a page token that is not the current page (A21), a created-report handle that names no held report (A37), a span handle that names no open span (A40), or an error report still queued when the SDK was stopped (A30). */
        STALE("stale");

        final String code;

        Reason(final String code) {
            this.code = code;
        }
    }

    static final Outcome OK = new Outcome(null, 0L);

    final Reason reason;
    /** Only meaningful for channelNow. */
    final long ms;
    /** A26: a stale publish for the main surface; the glue then tells the current page via pageChanged. */
    final boolean staleMain;
    /** A29: the values a data call resolves with (a key may map to null); null for a plain resolve. */
    final java.util.Map<String, Object> result;

    private Outcome(final Reason reason, final long ms) {
        this(reason, ms, false, null);
    }

    private Outcome(final Reason reason, final long ms, final boolean staleMain) {
        this(reason, ms, staleMain, null);
    }

    private Outcome(final Reason reason, final long ms, final boolean staleMain, final java.util.Map<String, Object> result) {
        this.reason = reason;
        this.ms = ms;
        this.staleMain = staleMain;
        this.result = result;
    }

    /** Resolves with one key; the value may be null (it then reaches JS as null, not as an absent key). */
    static Outcome with(final String key, final Object value) {
        final java.util.Map<String, Object> map = new java.util.LinkedHashMap<>();
        map.put(key, value);
        return new Outcome(null, 0L, false, map);
    }

    /** Resolves with every entry of {@code map}. */
    static Outcome withAll(final java.util.Map<String, Object> map) {
        return new Outcome(null, 0L, false, new java.util.LinkedHashMap<>(map));
    }

    static Outcome staleMainPublish() {
        return new Outcome(Reason.STALE, 0L, true);
    }

    /** An invalid publish for {@code main} that came from an OLD page: still rejected invalid, but the current page must be told. */
    static Outcome invalidFromOldMainPage() {
        return new Outcome(Reason.INVALID, 0L, true);
    }

    static Outcome ok() {
        return OK;
    }

    static Outcome ms(final long value) {
        return new Outcome(null, value);
    }

    static Outcome fail(final Reason reason) {
        return new Outcome(reason, 0L);
    }

    boolean isOk() {
        return reason == null;
    }

    static String code(final String operation, final Reason reason) {
        return "bugsee." + operation + "." + reason.code;
    }
}
