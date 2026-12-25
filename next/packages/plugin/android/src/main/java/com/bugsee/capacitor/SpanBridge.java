package com.bugsee.capacitor;

import com.bugsee.library.contracts.performance.Span;
import com.bugsee.library.contracts.performance.SpanStatus;
import com.bugsee.library.contracts.performance.Transaction;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Performance spans (A40): the four operations behind the bridge methods {@code startTransaction}, {@code startChildSpan},
 * {@code updateSpan} and {@code finishSpan}. Native owns the spans; JS holds opaque handles. Every operation validates its input (a
 * malformed argument is {@code invalid}), then looks the handle up ({@code stale} when it is gone: finished, cancelled with its parent,
 * evicted at the limit, or released by a stop of the SDK, a page reload or the destruction of the plugin) and reports a code-only
 * {@link Outcome}. Nothing from an exception or a user value is carried out.
 *
 * <p>Calls run one at a time under the table's lock. Spans are reached only through their handle: nothing here reads or sets the SDK's
 * per-thread active span.
 */
final class SpanBridge {
    /** The longest name, operation, description or attribute text, in UTF-16 units (wrapper policy; the facade checks the same). */
    static final int TEXT_MAX_UNITS = 1024;

    /** The SDK's statuses in the order of the bridge integers 0 to 5. */
    private static final SpanStatus[] STATUSES = {
            SpanStatus.OK, SpanStatus.ERROR, SpanStatus.TIMEOUT, SpanStatus.CANCELLED, SpanStatus.DEADLINE_EXCEEDED, SpanStatus.UNKNOWN,
    };

    private static final java.util.Set<String> PATCH_FIELDS = new java.util.HashSet<>(java.util.Arrays.asList(
            "name", "description", "attributeName", "attributeJson", "status"));

    private final SpanHandles table;
    private final BridgeOps.SdkPort sdk;
    private final Object lock;

    SpanBridge(final SpanHandles table, final BridgeOps.SdkPort sdk) {
        this.table = table;
        this.lock = table.opLock;
        this.sdk = sdk;
    }

    private static String handleArg(final Object handle) {
        return handle instanceof String && !((String) handle).isEmpty() ? (String) handle : null;
    }

    private static String textArg(final Object value) {
        return value instanceof String && !((String) value).isEmpty() && ((String) value).length() <= TEXT_MAX_UNITS ? (String) value : null;
    }

    /** The SDK status for a bridge integer 0 to 5, or null. */
    static SpanStatus status(final Object value) {
        final Long n = value instanceof Number ? PayloadJson.integral(value) : null;
        return n == null || n < 0 || n >= STATUSES.length ? null : STATUSES[n.intValue()];
    }

    /** Capacitor delivers a JS {@code null} as {@link JSONObject#NULL}; an absent field is Java null. Both mean "not given". */
    private static Object given(final Object value) {
        return value == null || JSONObject.NULL.equals(value) ? null : value;
    }

    private static String orEmpty(final String value) {
        return value == null ? "" : value;
    }

    /** The span the handle names, or null (unknown, or the SDK reports it finished: it is dropped then). Caller holds the lock. */
    private SpanHandles.Entry live(final String handle) {
        final SpanHandles.Entry entry = table.get(handle);
        if (entry == null) {
            return null;
        }
        boolean finished;
        try {
            finished = entry.span.isFinished();
        } catch (final Throwable t) {
            Diag.failure("spanFinished", t.getClass());
            finished = true;
        }
        if (finished) {
            table.remove(handle);
            return null;
        }
        return entry;
    }

    /** Cancels what is no longer held; one span the SDK refuses must not strand the others. Caller holds the lock. */
    private static void cancel(final List<SpanHandles.Entry> entries) {
        for (final SpanHandles.Entry entry : entries) {
            // A span that cannot say whether it is finished is cancelled anyway: finishing a finished span is the SDK's own no-op.
            boolean finished = false;
            try {
                finished = entry.span.isFinished();
            } catch (final Throwable t) {
                Diag.failure("spanFinished", t.getClass());
            }
            if (finished) {
                continue;
            }
            try {
                entry.span.finish(SpanStatus.CANCELLED);
            } catch (final Throwable t) {
                Diag.failure("cancelSpan", t.getClass());
            }
        }
    }

    /** The eviction log line is written for the 1st, 2nd, 4th, 8th ... eviction, so an app that leaks spans does not flood the log. */
    static boolean logsEviction(final long count) {
        return count > 0 && (count & (count - 1)) == 0;
    }

    private Outcome admitted(final Span span, final Object owner, final boolean transaction) {
        // Read before the span is held: a getter that throws must not leave a handle JS never hears of. The span is open in the SDK by
        // now and nobody will finish it, so it is cancelled (best effort) before the failure goes on.
        final String spanId;
        final String traceId;
        final Boolean sampled;
        try {
            if (span.isFinished()) {
                return Outcome.fail(Outcome.Reason.UNAVAILABLE); // finished the moment it is made: the SDK's no-op span, nothing to hold
            }
            spanId = orEmpty(span.getSpanId());
            traceId = orEmpty(span.getTraceId());
            sampled = transaction ? Boolean.valueOf(((Transaction) span).isSampled()) : null;
        } catch (final Throwable t) {
            final List<SpanHandles.Entry> orphan = new ArrayList<>();
            orphan.add(new SpanHandles.Entry("", span, owner, 0));
            cancel(orphan);
            throw t;
        }
        final List<SpanHandles.Entry> evicted = new ArrayList<>();
        final String handle = table.add(span, owner, evicted);
        if (handle == null) {
            // The instance that asked was destroyed while the start was running: the span is cancelled, nobody could ever finish it.
            final List<SpanHandles.Entry> orphan = new ArrayList<>();
            orphan.add(new SpanHandles.Entry("", span, owner, 0));
            cancel(orphan);
            return Outcome.fail(transaction ? Outcome.Reason.FAILED : Outcome.Reason.STALE);
        }
        if (!evicted.isEmpty() && logsEviction(table.evictions())) {
            Diag.note("spanEvicted"); // the oldest open span was cancelled for this one: the app is not finishing its spans
        }
        cancel(evicted);
        // Cancelling an evicted parent cancels the children still open under it (the span being made may be one of them): their handles go too.
        table.removeFinished();
        if (table.get(handle) == null) {
            return Outcome.fail(Outcome.Reason.STALE); // its parent was the span evicted for it
        }
        final Map<String, Object> result = new LinkedHashMap<>();
        result.put("handle", handle);
        result.put("spanId", spanId);
        result.put("traceId", traceId);
        if (sampled != null) {
            result.put("sampled", sampled);
        }
        return Outcome.withAll(result);
    }

    // ---- start -------------------------------------------------------------------------------------------

    /** {@code owner} is the plugin instance whose destruction cancels the span. */
    Outcome startTransaction(final Object owner, final Object name, final Object operation, final Object attributesJsonField) {
        final String n = textArg(name);
        final String o = textArg(operation);
        final Object attributesJson = given(attributesJsonField);
        Map<String, Object> attributes = null;
        if (attributesJson != null) {
            attributes = ScalarJson.parseFlatObject(attributesJson);
            if (attributes == null || !attributesValid(attributes)) {
                return Outcome.fail(Outcome.Reason.INVALID);
            }
        }
        if (n == null || o == null) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final Map<String, Object> given = attributes;
        synchronized (lock) {
            if (table.isReleased(owner)) {
                return Outcome.fail(Outcome.Reason.FAILED); // the instance was destroyed: the SDK is not asked
            }
            return BridgeOps.guarded("startTransaction", () -> {
                final Transaction transaction = sdk.startTransaction(n, o, given);
                if (transaction == null) {
                    return Outcome.fail(Outcome.Reason.UNAVAILABLE); // the SDK gives no span (performance monitoring is off)
                }
                return admitted(transaction, owner, true);
            });
        }
    }

    Outcome startChild(final Object handle, final Object operation, final Object descriptionField) {
        final String id = handleArg(handle);
        final String o = textArg(operation);
        final Object description = given(descriptionField);
        final boolean hasDescription = description != null;
        if (id == null || o == null || (hasDescription && (!(description instanceof String) || ((String) description).length() > TEXT_MAX_UNITS))) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        synchronized (lock) {
            final SpanHandles.Entry parent = live(id);
            if (parent == null) {
                return Outcome.fail(Outcome.Reason.STALE);
            }
            if (table.isReleased(parent.owner)) {
                return Outcome.fail(Outcome.Reason.STALE); // the parent's instance was destroyed: the SDK is not asked
            }
            return BridgeOps.guarded("startChildSpan", () -> {
                final Span child = hasDescription ? parent.span.startChildSpan(o, (String) description) : parent.span.startChildSpan(o);
                if (child == null) {
                    return Outcome.fail(Outcome.Reason.UNAVAILABLE);
                }
                return admitted(child, parent.owner, false);
            });
        }
    }

    private static boolean attributeValid(final String name, final Object value) {
        return !name.isEmpty() && name.length() <= TEXT_MAX_UNITS && value != null
                && (!(value instanceof String) || ((String) value).length() <= TEXT_MAX_UNITS);
    }

    private static boolean attributesValid(final Map<String, Object> attributes) {
        for (final Map.Entry<String, Object> e : attributes.entrySet()) {
            if (!attributeValid(e.getKey(), e.getValue())) {
                return false;
            }
        }
        return true;
    }

    // ---- update ---------------------------------------------------------------------------------------

    private static final class Patch {
        String name;
        boolean hasDescription;
        String description;
        String attributeName;
        Object attributeValue;
        SpanStatus status;
    }

    /** Every field is checked before any is applied; null is {@code invalid}. */
    private static Patch parsePatch(final Object json) {
        final JSONObject o = PayloadJson.parseObject(json);
        if (o == null) {
            return null;
        }
        final Iterator<String> keys = o.keys();
        while (keys.hasNext()) {
            if (!PATCH_FIELDS.contains(keys.next())) {
                return null;
            }
        }
        final Patch p = new Patch();
        if (o.has("name")) {
            p.name = textArg(o.opt("name"));
            if (p.name == null) {
                return null;
            }
        }
        if (o.has("description")) {
            final Object v = o.opt("description");
            if (!JSONObject.NULL.equals(v) && !(v instanceof String && ((String) v).length() <= TEXT_MAX_UNITS)) {
                return null;
            }
            p.hasDescription = true;
            p.description = v instanceof String ? (String) v : null;
        }
        if (o.has("attributeName") != o.has("attributeJson")) {
            return null;
        }
        if (o.has("attributeName")) {
            final Object name = o.opt("attributeName");
            final Object value = name instanceof String ? ScalarJson.parseScalar(o.opt("attributeJson")) : null;
            if (!(name instanceof String) || !attributeValid((String) name, value)) {
                return null;
            }
            p.attributeName = (String) name;
            p.attributeValue = value;
        }
        if (o.has("status")) {
            p.status = status(o.opt("status"));
            if (p.status == null) {
                return null;
            }
        }
        return p;
    }

    Outcome update(final Object handle, final Object json) {
        final String id = handleArg(handle);
        final Patch patch = id == null ? null : parsePatch(json);
        if (patch == null) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        synchronized (lock) {
            final SpanHandles.Entry entry = live(id);
            if (entry == null) {
                return Outcome.fail(Outcome.Reason.STALE);
            }
            return BridgeOps.guarded("updateSpan", () -> {
                if (patch.name != null) {
                    entry.span.setName(patch.name);
                }
                if (patch.hasDescription) {
                    entry.span.setDescription(patch.description);
                }
                if (patch.attributeName != null) {
                    entry.span.setAttribute(patch.attributeName, patch.attributeValue);
                }
                if (patch.status != null) {
                    entry.span.setStatus(patch.status);
                }
                return Outcome.ok();
            });
        }
    }

    // ---- finish -------------------------------------------------------------------------------------

    /** {@code status} is null (the SDK's no-argument finish) or an integer 0 to 5. */
    Outcome finish(final Object handle, final Object statusField) {
        final String id = handleArg(handle);
        final Object status = given(statusField);
        final SpanStatus given = status == null ? null : status(status);
        if (id == null || (status != null && given == null)) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        synchronized (lock) {
            final SpanHandles.Entry entry = live(id);
            if (entry == null) {
                return Outcome.fail(Outcome.Reason.STALE);
            }
            table.remove(id); // spent whatever the SDK answers
            try {
                return BridgeOps.guarded("finishSpan", () -> {
                    if (given == null) {
                        entry.span.finish();
                    } else {
                        entry.span.finish(given);
                    }
                    return Outcome.ok();
                });
            } finally {
                table.removeFinished(); // a parent's finish cancels the children still open under it: their handles go too
            }
        }
    }

    // ---- release --------------------------------------------------------------------------------------

    /** A page reload, or a stop of the SDK: every open span is cancelled and dropped. */
    void release() {
        synchronized (lock) {
            cancel(table.removeAll());
        }
    }

    /** The plugin instance {@code owner} is destroyed: its spans (and no one else's) are cancelled and dropped. */
    void releaseOwned(final Object owner) {
        synchronized (lock) {
            cancel(table.removeOwned(owner));
        }
    }

    /** A stop begins; see {@link SpanHandles#beginStop()}. */
    int beginStop() {
        final int stop = table.beginStop();
        release();
        return stop;
    }

    /** A stop answered (also late): drops what the run it ended still holds. */
    void releaseAfterStop(final int stop) {
        synchronized (lock) {
            cancel(table.removeUpToStop(stop));
        }
    }
}
