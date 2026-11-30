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
 *       {@code lifecycle} LISTENER attaches ({@link #lifecycleListenerAttached()}), not merely until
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

    private final Object lock = new Object();
    private final Deque<String[]> buffered = new ArrayDeque<>();
    private EventEmitter emitter;
    private boolean listening;
    private boolean draining;
    private String status = STATUS_UNKNOWN;

    /** Attaches (or, with null, detaches) the emitter. Any change of emitter (including detaching) forgets the listener. */
    void setEmitter(final EventEmitter next) {
        synchronized (lock) {
            if (emitter != next) {
                // A different emitter has no JS listener yet: buffer until its own one attaches.
                listening = false;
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
            }
        }
    }

    /** The first (or any further) JS {@code lifecycle} listener attached: drain the buffer, in order. */
    void lifecycleListenerAttached() {
        final EventEmitter target;
        synchronized (lock) {
            target = emitter;
            if (target == null || draining) {
                return;
            }
            draining = true;
        }
        try {
            while (true) {
                final String[] next;
                synchronized (lock) {
                    if (emitter != target) {
                        // The emitter was cleared or replaced mid-drain: stop, keep the rest buffered,
                        // and do NOT mark the hub as listening (no emitter, or a new one with no listener).
                        draining = false;
                        return;
                    }
                    next = buffered.pollFirst();
                    if (next == null) {
                        draining = false;
                        listening = true;
                        return;
                    }
                }
                deliverLifecycle(target, next[0], next[1]);
            }
        } finally {
            synchronized (lock) {
                draining = false;
            }
        }
    }

    /** Last recorded Launching/Launched/Stopping/Stopped transition, lowercase, or "unknown". */
    String status() {
        synchronized (lock) {
            return status;
        }
    }

    void lifecycle(final String name, final String dataJson) {
        final EventEmitter target;
        synchronized (lock) {
            final String mapped = statusFor(name);
            if (mapped != null) {
                status = mapped;
            }
            if (emitter == null || !listening || draining) {
                if (buffered.size() >= MAX_BUFFERED_LIFECYCLE) {
                    buffered.removeFirst();
                }
                buffered.addLast(new String[] {name, dataJson});
                return;
            }
            target = emitter;
        }
        deliverLifecycle(target, name, dataJson);
    }

    /** @return false when nobody listens or delivery threw; the caller then answers null itself. */
    boolean dataRequest(final String id, final String type) {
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
            target.emitDataRequest(id, type);
            return true;
        } catch (final Throwable t) {
            Diag.failure("emitDataRequest", t.getClass());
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

    private static void deliverLifecycle(final EventEmitter target, final String name, final String dataJson) {
        try {
            target.emitLifecycle(name, dataJson);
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
