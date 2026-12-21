package com.bugsee.capacitor;

import android.content.Context;

import com.bugsee.library.contracts.common.Callback1;
import com.bugsee.library.contracts.internal.BugseeWrapperChannel;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.Serializable;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * The operations behind the Capacitor plugin methods, free of Capacitor types so that JVM tests
 * can drive them with raw payloads. Every method validates its input and reports a code-only
 * {@link Outcome}; nothing from an exception or from a user value is carried out.
 */
final class BridgeOps {
    /** The SDK lifecycle entry points, as a seam. */
    interface SdkPort {
        void launch(Context context, String token, Map<String, Serializable> options, Callback1<Boolean> done);

        void stop(Runnable done);
    }

    interface Done {
        void done(Outcome outcome);
    }

    /** Delayed tasks, as a seam so deadlines are testable without waiting. */
    interface Scheduler {
        /** Runs {@code task} once after {@code delayMs}; the returned runnable cancels it. */
        Runnable schedule(Runnable task, long delayMs);
    }

    /** A17: {@code stop} rejects {@code failed} when the SDK has not completed within this time. */
    static final long STOP_DEADLINE_MS = 10_000L;

    private final WrapperRuntime runtime;
    private final ChannelBridge channel;
    private final SdkPort sdk;
    private final Scheduler scheduler;

    BridgeOps(final WrapperRuntime runtime, final ChannelBridge channel, final SdkPort sdk) {
        this(runtime, channel, sdk, DeadlineThread.INSTANCE);
    }

    BridgeOps(final WrapperRuntime runtime, final ChannelBridge channel, final SdkPort sdk, final Scheduler scheduler) {
        this.runtime = runtime;
        this.channel = channel;
        this.sdk = sdk;
        this.scheduler = scheduler;
    }

    /** One shared daemon thread for deadlines; it never keeps the process alive. */
    private static final class DeadlineThread implements Scheduler {
        static final DeadlineThread INSTANCE = new DeadlineThread();

        private final java.util.concurrent.ScheduledExecutorService executor =
                java.util.concurrent.Executors.newSingleThreadScheduledExecutor(r -> {
                    final Thread thread = new Thread(r, "bugsee-capacitor-deadline");
                    thread.setDaemon(true);
                    return thread;
                });

        @Override
        public Runnable schedule(final Runnable task, final long delayMs) {
            final java.util.concurrent.ScheduledFuture<?> future =
                    executor.schedule(task, delayMs, java.util.concurrent.TimeUnit.MILLISECONDS);
            return () -> future.cancel(false);
        }
    }

    ChannelBridge channel() {
        return channel;
    }

    // ---- identity -----------------------------------------------------------------------------

    Outcome setWrapperInfo(final Object json) {
        final JSONObject o = PayloadJson.parseObject(json);
        if (o == null) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final Map<String, String> context = new LinkedHashMap<>();
        final Object rawContext = o.opt("context");
        if (rawContext instanceof JSONObject) {
            final JSONObject c = (JSONObject) rawContext;
            final Iterator<String> keys = c.keys();
            while (keys.hasNext()) {
                final String key = keys.next();
                final Object value = c.opt(key);
                if (value instanceof String) { // non-string values are dropped
                    context.put(key, (String) value);
                }
            }
        }
        // A12: type and version are native constants; any JS value for them is ignored.
        final WrapperIdentity identity = new WrapperIdentity(
                WrapperIdentity.WRAPPER_TYPE,
                WrapperIdentity.WRAPPER_VERSION,
                PayloadJson.string(o, "build"),
                context);
        return runtime.registry.register(identity) ? Outcome.ok() : Outcome.fail(Outcome.Reason.FAILED);
    }

    // ---- SDK lifecycle --------------------------------------------------------------------------

    void launch(final Context context, final Object token, final Object optionsJson, final Done done) {
        if (!(token instanceof String) || ((String) token).isEmpty() || !(optionsJson instanceof String)) {
            done.done(Outcome.fail(Outcome.Reason.INVALID));
            return;
        }
        final Map<String, Serializable> options = LaunchOptions.parse((String) optionsJson);
        if (options == null) {
            done.done(Outcome.fail(Outcome.Reason.INVALID));
            return;
        }
        if (context == null) {
            // The plugin has no Context before it is attached: fail like any other launch failure.
            Diag.failure("launch", NullPointerException.class);
            done.done(Outcome.fail(Outcome.Reason.FAILED));
            return;
        }
        // A27: only a refusal the SDK makes synchronously (inside sdk.launch) rejects. A completion that
        // arrives after sdk.launch returned is ignored: the promise has already resolved ok, and the
        // lifecycle events report what happened.
        final AtomicBoolean answered = new AtomicBoolean();
        final AtomicBoolean inCall = new AtomicBoolean(true);
        try {
            sdk.launch(context, (String) token, options, ok -> {
                if (inCall.get() && answered.compareAndSet(false, true)) {
                    done.done(Boolean.TRUE.equals(ok) ? Outcome.ok() : Outcome.fail(Outcome.Reason.FAILED));
                }
            });
        } catch (final Throwable t) {
            Diag.failure("launch", t.getClass());
            if (answered.compareAndSet(false, true)) {
                done.done(Outcome.fail(Outcome.Reason.FAILED));
            }
        } finally {
            inCall.set(false);
        }
        if (answered.compareAndSet(false, true)) {
            done.done(Outcome.ok()); // submitted, no synchronous refusal
        }
    }

    void stop(final Done done) {
        final AtomicBoolean answered = new AtomicBoolean();
        // A17: no completion within 10 s rejects failed; a later completion is then ignored.
        final Runnable cancelDeadline = scheduler.schedule(() -> {
            if (answered.compareAndSet(false, true)) {
                done.done(Outcome.fail(Outcome.Reason.FAILED));
            }
        }, STOP_DEADLINE_MS);
        try {
            sdk.stop(() -> {
                if (answered.compareAndSet(false, true)) {
                    cancelDeadline.run();
                    done.done(Outcome.ok());
                }
            });
        } catch (final Throwable t) {
            Diag.failure("stop", t.getClass());
            if (answered.compareAndSet(false, true)) {
                cancelDeadline.run();
                done.done(Outcome.fail(Outcome.Reason.FAILED));
            }
        }
    }

    // ---- data replies -----------------------------------------------------------------------------

    Outcome dataReply(final Object id, final Object hasPayload, final Object payload) {
        if (!(id instanceof String) || ((String) id).isEmpty() || !(hasPayload instanceof Boolean)) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final boolean has = (Boolean) hasPayload;
        if (has && !(payload instanceof String)) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        runtime.data.reply((String) id, has, has ? (String) payload : null);
        return Outcome.ok();
    }

    // ---- secure rectangles --------------------------------------------------------------------------

    /** Complete publish schema (A8, A21): any other field, {@code claim} included, is invalid. */
    static final java.util.Set<String> PUBLISH_FIELDS = new java.util.HashSet<>(
            java.util.Arrays.asList("surface", "display", "dpr", "viewportScale", "rects", "page"));

    /**
     * A8, A21: {@code { surface, display (ignored), dpr, viewportScale, rects, page }}. {@code page}
     * is REQUIRED and must be an integer; a payload that cannot be parsed, has an unknown field, a
     * bad surface or rects, or a missing/non-integer page is {@code invalid}; it stores nothing, and marks that surface unknown
     * (fail closed) when it can be attributed: always for main, only with a readable page for any other surface.
     * A page that is not the current generation is {@code stale}: nothing is stored and the main
     * surface is (or becomes) UNKNOWN, i.e. fail closed. A missing or bad dpr/viewportScale is
     * accepted and makes that surface fail closed.
     */
    Outcome publishSecureRectangles(final Object json) {
        final JSONObject o = PayloadJson.parseObject(json);
        if (o == null) {
            // Cannot attribute the payload to a surface or a page, so nothing can be marked here.
            // The JS side must treat the rejection as "my set is not in force" and republish.
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final Outcome outcome = publishParsed(o);
        if (outcome.reason == Outcome.Reason.INVALID) {
            // FAIL CLOSED: a rejected publish must never leave the previous rectangles in force as if
            // they were current. When the surface and the page can be read, mark that surface unknown.
            final String surface = PayloadJson.string(o, "surface");
            final Long page = PayloadJson.integral(o.opt("page"));
            if (surface != null && !surface.isEmpty()) {
                final boolean main = SecureRectangleStore.MAIN_SURFACE.equals(surface);
                // Main is marked even when the page is unreadable (there is one main surface, so the
                // attribution is certain). A non-main surface needs a readable page, so junk names create nothing.
                if (main || page != null) {
                    runtime.secure.failClosedAfterInvalid(page == null ? 0L : page, surface);
                }
                // An old page's malformed publish leaves main masked, and the current page has no reason to republish: tell it (A26).
                if (main && page != null && page != (long) runtime.secure.page()) {
                    return Outcome.invalidFromOldMainPage();
                }
            }
        }
        return outcome;
    }

    private Outcome publishParsed(final JSONObject o) {
        final Iterator<String> keys = o.keys();
        while (keys.hasNext()) {
            if (!PUBLISH_FIELDS.contains(keys.next())) {
                return Outcome.fail(Outcome.Reason.INVALID);
            }
        }
        final String surface = PayloadJson.string(o, "surface");
        final Object rects = o.opt("rects");
        final Long page = PayloadJson.integral(o.opt("page"));
        if (surface == null || surface.isEmpty() || !(rects instanceof JSONArray) || page == null) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final JSONArray list = (JSONArray) rects;
        if (list.length() > SecureRectangleStore.MAX_RECTS_PER_PUBLISH) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final double[] flat = new double[list.length() * 4];
        for (int i = 0; i < list.length(); i++) {
            final Object item = list.opt(i);
            if (!(item instanceof JSONArray) || ((JSONArray) item).length() != 4) {
                return Outcome.fail(Outcome.Reason.INVALID);
            }
            for (int j = 0; j < 4; j++) {
                final Double value = PayloadJson.number(((JSONArray) item).opt(j));
                if (value == null) {
                    return Outcome.fail(Outcome.Reason.INVALID);
                }
                flat[i * 4 + j] = value;
            }
        }
        final Double dpr = PayloadJson.number(o.opt("dpr"));
        final Double viewportScale = PayloadJson.number(o.opt("viewportScale"));
        // The page check and the write are ONE step inside the store's lock (A24).
        final SecureRectangleStore.PublishResult result = runtime.secure.publish(page, surface,
                dpr == null ? Double.NaN : dpr, viewportScale == null ? Double.NaN : viewportScale, flat);
        if (result == SecureRectangleStore.PublishResult.STALE) {
            return SecureRectangleStore.MAIN_SURFACE.equals(surface)
                    ? Outcome.staleMainPublish() : Outcome.fail(Outcome.Reason.STALE);
        }
        return Outcome.ok();
    }

    Outcome releaseSecureSurface(final Object surface) {
        return releaseSecureSurface(surface, null);
    }

    Outcome releaseSecureSurface(final Object surface, final Object page) {
        if (!(surface instanceof String) || ((String) surface).isEmpty()) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        Long issuedPage = null;
        if (page != null && page != JSONObject.NULL) {
            issuedPage = PayloadJson.integral(page);
            if (issuedPage == null) {
                return Outcome.fail(Outcome.Reason.INVALID);
            }
        }
        runtime.secure.release((String) surface, issuedPage);
        return Outcome.ok();
    }

    // ---- startup hold ---------------------------------------------------------------------------------

    /**
     * Releases the startup hold on the LATEST channel; when none has arrived yet the request is remembered
     * and applied on arrival (also to a replacement channel). Idempotent, OK either way.
     */
    Outcome wrapperReady() {
        return runtime.registry.requestReady() ? Outcome.ok() : Outcome.fail(Outcome.Reason.FAILED);
    }
}
