package com.bugsee.capacitor;

import com.bugsee.library.contracts.lifecycle.LifecycleEvents;

import org.json.JSONObject;

import java.util.ArrayDeque;
import java.util.Deque;

/**
 * Native-to-JS delivery (amendments A1, A11).
 *
 * <ul>
 *   <li>Lifecycle events are buffered (cap {@link #MAX_BUFFERED_LIFECYCLE}) until the first JS
 *       {@code lifecycle} LISTENER attaches ({@link #lifecycleListenerAttached}), not merely until
 *       an emitter exists: the plugin is loaded before any listener, and a notify with no listener
 *       is dropped by Capacitor. On attach the buffer is drained in order; a live event that
 *       arrives meanwhile queues behind it, so it can never overtake a buffered one.</li>
 *   <li>The last Launching/Launched/Stopping/Stopped transition is recorded natively, whether or
 *       not anybody listens, and served by {@link #status()} (A1).</li>
 *   <li>A data request is emitted only when JS has a {@code dataRequest} listener; otherwise the
 *       caller answers null at once.</li>
 * </ul>
 */
final class EmitterHub {
    static final int MAX_BUFFERED_LIFECYCLE = 32;
    static final String STATUS_UNKNOWN = "unknown";
    static final String EVENT_LIFECYCLE = "lifecycle";
    static final String EVENT_DATA_REQUEST = "dataRequest";
    static final String EVENT_REPORT_HANDLER = "reportHandler";

    private final Object lock = new Object();
    private final Deque<Buffered> buffered = new ArrayDeque<>();
    private EventEmitter emitter;
    private boolean listening;
    /** The emitter a drain is running for, or null. Only that drain may clear it. */
    private EventEmitter drainOwner;
    /** The CURRENT emitter's listener attached while another emitter's drain was running: that drain hands over. */
    private boolean attachPending;
    private String status = STATUS_UNKNOWN;
    /** A54: how many Launching events were seen; each event carries the value at the moment it arrived (a Launching counts itself). */
    private long run;

    /** A lifecycle event held until a listener attaches. */
    private static final class Buffered {
        final String name;
        final String dataJson;
        final long run;

        Buffered(final String name, final String dataJson, final long run) {
            this.name = name;
            this.dataJson = dataJson;
            this.run = run;
        }
    }

    /** Attaches (or, with null, detaches) the emitter. Any change of emitter (including detaching) forgets the listener. */
    void setEmitter(final EventEmitter next) {
        synchronized (lock) {
            if (emitter != next) {
                // A different emitter has no JS listener yet: buffer until its own one attaches.
                listening = false;
                attachPending = false;
            }
            emitter = next;
        }
    }

    /** Detaches only if {@code expected} is still the attached emitter. */
    void clearEmitter(final EventEmitter expected) {
        synchronized (lock) {
            if (emitter == expected) {
                emitter = null;
                listening = false;
                attachPending = false;
            }
        }
    }

    /**
     * The first (or any further) JS {@code lifecycle} listener of {@code from} attached: drain the buffer, in
     * order. A late attach from an emitter that has since been replaced is ignored (its listener cannot
     * receive what the current emitter sends). An attach while another emitter's drain runs is remembered,
     * and that drain hands over to the current emitter instead of stopping.
     */
    void lifecycleListenerAttached(final EventEmitter from) {
        EventEmitter target;
        synchronized (lock) {
            if (from == null || from != emitter) {
                return;
            }
            if (drainOwner != null) {
                attachPending = true;
                return;
            }
            drainOwner = from;
            target = from;
        }
        try {
            while (true) {
                final Buffered next;
                synchronized (lock) {
                    if (emitter != target) {
                        // The emitter was cleared or replaced mid-drain. Without an attach from the new one,
                        // stop, keep the rest buffered, and do NOT mark the hub as listening.
                        if (drainOwner == target) {
                            drainOwner = null;
                        }
                        if (!attachPending || emitter == null) {
                            return;
                        }
                        attachPending = false; // the new emitter's listener attached meanwhile: continue for it
                        drainOwner = emitter;
                        target = emitter;
                        continue;
                    }
                    next = buffered.pollFirst();
                    if (next == null) {
                        drainOwner = null;
                        attachPending = false;
                        listening = true;
                        return;
                    }
                }
                deliverLifecycle(target, next.name, next.dataJson, next.run);
            }
        } finally {
            synchronized (lock) {
                if (drainOwner == target) {
                    drainOwner = null;
                }
            }
        }
    }

    /** Last recorded Launching/Launched/Stopping/Stopped transition, lowercase, or "unknown". */
    String status() {
        synchronized (lock) {
            return status;
        }
    }

    /** The status and the run counter (A54) read under one lock, so the pair is consistent. */
    Object[] statusAndRun() {
        synchronized (lock) {
            return new Object[] {status, run};
        }
    }

    /** A54: the number of Launching events seen so far. */
    long run() {
        synchronized (lock) {
            return run;
        }
    }

    void lifecycle(final String name, final String dataJson) {
        final EventEmitter target;
        final long stamp;
        synchronized (lock) {
            final String mapped = statusFor(name);
            if (mapped != null) {
                status = mapped;
            }
            if ("launching".equals(mapped)) {
                run += 1;
            }
            stamp = run;
            if (emitter == null || !listening || drainOwner != null) {
                if (buffered.size() >= MAX_BUFFERED_LIFECYCLE) {
                    buffered.removeFirst();
                }
                buffered.addLast(new Buffered(name, dataJson, stamp));
                return;
            }
            target = emitter;
        }
        deliverLifecycle(target, name, dataJson, stamp);
    }

    /** True when a data request would reach JS: an emitter is attached and listens. Never throws. */
    boolean hasDataRequestListener() {
        final EventEmitter target;
        synchronized (lock) {
            target = emitter;
        }
        try {
            return target != null && target.hasListeners(EVENT_DATA_REQUEST);
        } catch (final Throwable t) {
            return false;
        }
    }

    /** @return false when nobody listens or delivery threw; the caller then answers null itself. */
    boolean dataRequest(final String id, final String type, final long emittedAt, final DataRequestBroker.Placement placement) {
        final EventEmitter target;
        synchronized (lock) {
            target = emitter;
        }
        if (target == null) {
            return false;
        }
        try {
            if (!target.hasListeners(EVENT_DATA_REQUEST)) {
                return false;
            }
            target.emitDataRequest(id, type, emittedAt, placement);
            return true;
        } catch (final Throwable t) {
            Diag.failure("emitDataRequest", t.getClass());
            return false;
        }
    }

    /** A52: @return false when nobody listens or delivery threw; the caller then ends the delivery itself. */
    boolean reportHandler(final String handle, final String phase, final String reportId, final String type, final long deadlineMs) {
        final EventEmitter target;
        synchronized (lock) {
            target = emitter;
        }
        if (target == null) {
            return false;
        }
        try {
            if (!target.hasListeners(EVENT_REPORT_HANDLER)) {
                return false;
            }
            target.emitReportHandler(handle, phase, reportId, type, deadlineMs);
            return true;
        } catch (final Throwable t) {
            Diag.failure("emitReportHandler", t.getClass());
            return false;
        }
    }

    private static String statusFor(final String strippedName) {
        if (LifecycleNames.strip(LifecycleEvents.Launching).equals(strippedName)) {
            return "launching";
        }
        if (LifecycleNames.strip(LifecycleEvents.Launched).equals(strippedName)) {
            return "launched";
        }
        if (LifecycleNames.strip(LifecycleEvents.Stopping).equals(strippedName)) {
            return "stopping";
        }
        if (LifecycleNames.strip(LifecycleEvents.Stopped).equals(strippedName)) {
            return "stopped";
        }
        return null;
    }

    private static void deliverLifecycle(final EventEmitter target, final String name, final String dataJson, final long run) {
        try {
            target.emitLifecycle(name, dataJson, run);
        } catch (final Throwable t) {
            Diag.failure("emitLifecycle", t.getClass());
        }
    }

    /** Serialises the SDK's lifecycle payload to JSON text, or null. Never throws. */
    static String toJsonText(final Object data) {
        if (data == null) {
            return null;
        }
        try {
            if (data instanceof CharSequence) {
                return JSONObject.quote(data.toString());
            }
            final Object wrapped = JSONObject.wrap(data);
            if (wrapped == null || JSONObject.NULL.equals(wrapped)) {
                return null;
            }
            if (wrapped instanceof JSONObject || wrapped instanceof org.json.JSONArray) {
                return wrapped.toString();
            }
            if (wrapped instanceof Number || wrapped instanceof Boolean) {
                final String text = wrapped.toString();
                return "NaN".equals(text) || text.contains("Infinity") ? null : text;
            }
            return JSONObject.quote(wrapped.toString());
        } catch (final Throwable t) {
            Diag.failure("lifecycleData", t.getClass());
            return null;
        }
    }
}
