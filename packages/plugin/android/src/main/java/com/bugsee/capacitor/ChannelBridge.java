package com.bugsee.capacitor;

import com.bugsee.library.contracts.exchange.Breadcrumb;
import com.bugsee.library.contracts.exchange.BugseeExchangeFactory;
import com.bugsee.library.contracts.exchange.NetworkEvent;
import com.bugsee.library.contracts.internal.BugseeWrapperChannel;
import com.bugsee.library.contracts.internal.LogSource;
import com.bugsee.library.contracts.options.LogLevel;

import org.json.JSONObject;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

/**
 * The forwarders of the wrapper channel. Every call reads the LATEST channel
 * from the registry at call time; nothing keeps its own copy (a superseded channel drops
 * silently). A call before registration or after stop is dropped without a word and is not an
 * error here either.
 */
final class ChannelBridge {
    /** Supplies the SDK's public exchange factory (a seam; the real one is Bugsee.getExchangeFactory()). */
    interface FactorySource {
        BugseeExchangeFactory get();
    }

    private static final boolean HAS_TIMESTAMPED_LOG = hasTimestampedLog();

    private final WrapperRegistry registry;
    private final FactorySource factories;

    ChannelBridge(final WrapperRegistry registry, final FactorySource factories) {
        this.registry = registry;
        this.factories = factories;
    }

    // ---- log -----------------------------------------------------------------------------

    Outcome log(final Object tag, final Object message, final Object level, final Object source, final Object timestamp) {
        if (!(message instanceof String)) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final BugseeWrapperChannel channel = registry.channel();
        if (channel == null) {
            return Outcome.ok();
        }
        final String tagText = tag instanceof String ? (String) tag : null;
        final LogLevel logLevel = mapLevel(level);
        final LogSource logSource = mapSource(source);
        final long ts = mapTimestamp(timestamp);
        try {
            if (HAS_TIMESTAMPED_LOG) {
                channel.log(tagText, (String) message, logLevel, logSource, ts);
            } else {
                channel.log(tagText, (String) message, logLevel, logSource);
            }
            return Outcome.ok();
        } catch (final Throwable t) {
            // The SDK call may throw.
            Diag.failure("channelLog", t.getClass());
            return Outcome.fail(Outcome.Reason.FAILED);
        }
    }

    /** The shared number is the SDK's own raw value; unknown or missing is null. */
    static LogLevel mapLevel(final Object level) {
        final Long raw = PayloadJson.integral(level);
        if (raw == null || raw < Byte.MIN_VALUE || raw > Byte.MAX_VALUE) {
            return null;
        }
        return LogLevel.fromRawValue(raw.byteValue());
    }

    /** Missing or invalid resolves to Custom natively; only the five accepted sources pass. */
    static LogSource mapSource(final Object source) {
        final Long raw = PayloadJson.integral(source);
        if (raw == null || raw < Byte.MIN_VALUE || raw > Byte.MAX_VALUE) {
            return LogSource.Custom;
        }
        final LogSource mapped = LogSource.fromRawValue(raw.byteValue(), LogSource.Custom);
        switch (mapped) {
            case Custom:
            case WebView:
            case StdOut:
            case StdErr:
            case Unknown:
                return mapped;
            default:
                return LogSource.Custom;
        }
    }

    /** -1 or any negative, a missing or a non-finite value is "now"; anything else is on the SDK clock. */
    static long mapTimestamp(final Object timestamp) {
        final Long raw = PayloadJson.integral(timestamp);
        if (raw == null || raw < 0L) {
            return BugseeWrapperChannel.TIMESTAMP_NOW;
        }
        return raw;
    }

    private static boolean hasTimestampedLog() {
        try {
            BugseeWrapperChannel.class.getMethod("log", String.class, String.class, LogLevel.class, LogSource.class, long.class);
            return true;
        } catch (final NoSuchMethodException e) {
            return false;
        } catch (final Throwable t) {
            return false;
        }
    }

    /** Amendment A2: the complete schema; anything else is invalid. {@code redirectedUrl} has no SDK slot and is ignored. */
    static final Set<String> NETWORK_FIELDS = new HashSet<>(Arrays.asList(
            "stage", "id", "timestamp", "mechanism", "method", "url", "redirectedUrl", "headers", "body", "size",
            "bodyByteSize", "bodyAbsenceReason", "responseCode", "statusText", "errorShortMessage",
            "errorDescription", "timings", "webSocketEventType"));

    /** Amendment A3: the complete breadcrumb schema. {@code requiresFiltering} is tolerated and ignored. */
    static final Set<String> BREADCRUMB_FIELDS = new HashSet<>(Arrays.asList(
            "category", "message", "type", "level", "timestamp", "data", "requiresFiltering"));

    /**
     * The accepted {@code bodyAbsenceReason} names (A21), DERIVED from the SDK enum's own wire
     * values (the SDK maps several constants to "cant_read_data"; the set de-duplicates). Validation
     * and the SDK mapping both go through this set, so they cannot drift apart.
     */
    static final Set<String> BODY_ABSENCE_REASONS = deriveBodyAbsenceReasons();

    private static Set<String> deriveBodyAbsenceReasons() {
        final Set<String> names = new java.util.TreeSet<>();
        for (final NetworkEvent.NetworkBodyAbsenceReason reason : NetworkEvent.NetworkBodyAbsenceReason.values()) {
            if (reason.getValue() != null) {
                names.add(reason.getValue());
            }
        }
        return java.util.Collections.unmodifiableSet(names);
    }

    /** Maps an accepted reason name to the SDK enum; null for anything outside {@link #BODY_ABSENCE_REASONS}. */
    static NetworkEvent.NetworkBodyAbsenceReason bodyAbsenceReason(final String name) {
        return name == null || !BODY_ABSENCE_REASONS.contains(name) ? null : NetworkEvent.NetworkBodyAbsenceReason.getByString(name);
    }

    private static final String[] NETWORK_STRINGS = {"stage", "id", "mechanism", "method", "url", "redirectedUrl", "body",
        "bodyAbsenceReason", "statusText", "errorShortMessage", "errorDescription", "webSocketEventType"};
    private static final String[] NETWORK_NUMBERS = {"timestamp", "size", "bodyByteSize", "responseCode"};

    /**
     * A2 field types, strictly: a present, non-null field of the wrong type is {@code invalid}
     * (never coerced), headers must be an object of strings (an array value is invalid), timings an
     * object of numbers, and an unknown {@code bodyAbsenceReason} name is invalid.
     */
    static boolean networkTypesValid(final JSONObject o) {
        for (final String key : NETWORK_STRINGS) {
            final Object v = o.opt(key);
            if (v != null && !JSONObject.NULL.equals(v) && !(v instanceof String)) {
                return false;
            }
        }
        for (final String key : NETWORK_NUMBERS) {
            final Object v = o.opt(key);
            if (v != null && !JSONObject.NULL.equals(v) && PayloadJson.number(v) == null) {
                return false;
            }
        }
        // The SDK takes bodyByteSize as an int: reject, never narrow.
        final Long bodyByteSize = PayloadJson.integral(o.opt("bodyByteSize"));
        if (bodyByteSize != null && (bodyByteSize < Integer.MIN_VALUE || bodyByteSize > Integer.MAX_VALUE)) {
            return false;
        }
        // A23: responseCode is an integer, 0 (none) or 100..599; the SDK takes an int, so never narrow.
        final Object rawCode = o.opt("responseCode");
        if (rawCode != null && !JSONObject.NULL.equals(rawCode)) {
            final Long code = PayloadJson.integral(rawCode);
            if (code == null || !(code == 0 || (code >= 100 && code <= 599))) {
                return false;
            }
        }
        final String reason = PayloadJson.string(o, "bodyAbsenceReason");
        if (reason != null && !BODY_ABSENCE_REASONS.contains(reason)) {
            return false;
        }
        final Object headers = o.opt("headers");
        if (headers != null && !JSONObject.NULL.equals(headers)) {
            if (!(headers instanceof JSONObject)) {
                return false;
            }
            final Iterator<String> keys = ((JSONObject) headers).keys();
            while (keys.hasNext()) {
                if (!(((JSONObject) headers).opt(keys.next()) instanceof String)) {
                    return false;
                }
            }
        }
        final Object timings = o.opt("timings");
        if (timings != null && !JSONObject.NULL.equals(timings)) {
            if (!(timings instanceof JSONObject)) {
                return false;
            }
            final Iterator<String> keys = ((JSONObject) timings).keys();
            while (keys.hasNext()) {
                if (PayloadJson.number(((JSONObject) timings).opt(keys.next())) == null) {
                    return false;
                }
            }
        }
        return true;
    }

    private static boolean hasUnknownField(final JSONObject o, final Set<String> allowed) {
        final Iterator<String> keys = o.keys();
        while (keys.hasNext()) {
            if (!allowed.contains(keys.next())) {
                return true;
            }
        }
        return false;
    }

    // ---- network event --------------------------------------------------------------------

    Outcome networkEvent(final Object json) {
        final JSONObject o = PayloadJson.parseObject(json);
        if (o == null) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        if (hasUnknownField(o, NETWORK_FIELDS) || !networkTypesValid(o)) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final String stageText = PayloadJson.string(o, "stage");
        final NetworkEvent.NetworkEventStage stage =
                stageText == null ? null : NetworkEvent.NetworkEventStage.fromString(stageText, null);
        if (stage == null) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final String wsText = PayloadJson.string(o, "webSocketEventType");
        final NetworkEvent.WebSocketEventType wsType =
                wsText == null ? null : NetworkEvent.WebSocketEventType.fromString(wsText);
        if (wsText != null && wsType == null) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final BugseeWrapperChannel channel = registry.channel();
        if (channel == null) {
            return Outcome.ok();
        }
        try {
            final BugseeExchangeFactory factory = factories.get();
            final Long ts = PayloadJson.integral(o.opt("timestamp"));
            final String reasonText = PayloadJson.string(o, "bodyAbsenceReason");
            final NetworkEvent event = factory.createNetworkEvent(
                    ts != null && ts > 0 ? ts : factory.currentTimestamp(),
                    stage,
                    PayloadJson.string(o, "id"),
                    PayloadJson.string(o, "mechanism"),
                    PayloadJson.string(o, "method"),
                    PayloadJson.string(o, "url"),
                    stringMap(o.opt("headers")),
                    PayloadJson.string(o, "body"),
                    orZero(PayloadJson.integral(o.opt("size"))),
                    (int) orZero(PayloadJson.integral(o.opt("bodyByteSize"))),
                    bodyAbsenceReason(reasonText),
                    (int) orZero(PayloadJson.integral(o.opt("responseCode"))),
                    PayloadJson.string(o, "statusText"),
                    PayloadJson.string(o, "errorShortMessage"),
                    PayloadJson.string(o, "errorDescription"),
                    doubleMap(o.opt("timings")));
            if (event == null) {
                return Outcome.fail(Outcome.Reason.UNAVAILABLE);
            }
            if (wsType != null) {
                event.setWebSocketEventType(wsType);
            }
            // Always filtered: the embedder's native filter still runs.
            channel.addNetworkEvent(event, true);
            return Outcome.ok();
        } catch (final Throwable t) {
            Diag.failure("channelNetworkEvent", t.getClass());
            return Outcome.fail(Outcome.Reason.FAILED);
        }
    }

    // ---- breadcrumb -------------------------------------------------------------------------

    /**
     * Amendment A3. {@code requiresFiltering} is NOT a parameter: the crumb always goes in with
     * {@code true}, so the app's native filter always runs. A timestamp that is not a number is
     * invalid; an absent one, or one outside (0, now], is replaced by the SDK clock
     * ({@code factory.currentTimestamp()}).
     */
    Outcome breadcrumb(final Object json) {
        final JSONObject o = PayloadJson.parseObject(json);
        if (o == null || hasUnknownField(o, BREADCRUMB_FIELDS)) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final String category = PayloadJson.string(o, "category");
        final String message = PayloadJson.string(o, "message");
        final String type = PayloadJson.string(o, "type");
        final String levelName = PayloadJson.string(o, "level");
        final Breadcrumb.Level level = levelName == null ? null : levelByName(levelName);
        if (category == null || message == null || type == null || level == null) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        // A3: timestamp?: number. A present value that is not a number is invalid (as on iOS).
        final Object rawTimestamp = o.opt("timestamp");
        if (rawTimestamp != null && !JSONObject.NULL.equals(rawTimestamp) && PayloadJson.number(rawTimestamp) == null) {
            return Outcome.fail(Outcome.Reason.INVALID);
        }
        final Object dataRaw = o.opt("data");
        Map<String, Object> data = null;
        if (dataRaw != null && !JSONObject.NULL.equals(dataRaw)) {
            if (!(dataRaw instanceof JSONObject)) {
                return Outcome.fail(Outcome.Reason.INVALID);
            }
            @SuppressWarnings("unchecked")
            final Map<String, Object> converted = (Map<String, Object>) PayloadJson.toJava(dataRaw);
            data = converted;
        }
        final BugseeWrapperChannel channel = registry.channel();
        if (channel == null) {
            return Outcome.ok();
        }
        try {
            final BugseeExchangeFactory factory = factories.get();
            final long now = factory.currentTimestamp();
            final Long ts = PayloadJson.integral(o.opt("timestamp"));
            final long stamp = ts != null && ts > 0 && ts <= now ? ts : now;
            final Breadcrumb crumb = factory.createBreadcrumb(stamp, category, message, level, type, data);
            if (crumb == null) {
                return Outcome.fail(Outcome.Reason.UNAVAILABLE);
            }
            channel.addBreadcrumb(crumb, true);
            return Outcome.ok();
        } catch (final Throwable t) {
            Diag.failure("channelBreadcrumb", t.getClass());
            return Outcome.fail(Outcome.Reason.FAILED);
        }
    }

    /** Levels cross as the shared lowercase names and are matched against the SDK's own names. */
    static Breadcrumb.Level levelByName(final String name) {
        for (final Breadcrumb.Level level : Breadcrumb.Level.values()) {
            if (level.toString().equals(name)) {
                return level;
            }
        }
        return null;
    }

    // ---- clock ------------------------------------------------------------------------------

    Outcome now() {
        final BugseeWrapperChannel channel = registry.channel();
        if (channel == null) {
            return Outcome.fail(Outcome.Reason.UNAVAILABLE);
        }
        try {
            return Outcome.ms(channel.currentTimeMillis());
        } catch (final Throwable t) {
            Diag.failure("channelNow", t.getClass());
            return Outcome.fail(Outcome.Reason.FAILED);
        }
    }

    // ---- helpers ----------------------------------------------------------------------------

    private static long orZero(final Long value) {
        return value == null ? 0L : value;
    }

    private static Map<String, String> stringMap(final Object value) {
        if (!(value instanceof JSONObject)) {
            return null;
        }
        final JSONObject object = (JSONObject) value;
        final Map<String, String> map = new LinkedHashMap<>();
        final Iterator<String> keys = object.keys();
        while (keys.hasNext()) {
            final String key = keys.next();
            final Object v = object.opt(key);
            if (v instanceof String) {
                map.put(key, (String) v);
            }
        }
        return map;
    }

    private static Map<String, Double> doubleMap(final Object value) {
        if (!(value instanceof JSONObject)) {
            return null;
        }
        final JSONObject object = (JSONObject) value;
        final Map<String, Double> map = new LinkedHashMap<>();
        final Iterator<String> keys = object.keys();
        while (keys.hasNext()) {
            final String key = keys.next();
            final Double v = PayloadJson.number(object.opt(key));
            if (v != null) {
                map.put(key, v);
            }
        }
        return map;
    }
}
