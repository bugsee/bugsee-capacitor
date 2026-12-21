package com.bugsee.capacitor;

import com.bugsee.library.contracts.options.NdkOptions;

import org.json.JSONObject;

import java.io.Serializable;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Turns the {@code optionsJson} of {@code launch} into the SDK's option map.
 *
 * <ul>
 *   <li>Keys are gated by {@link GeneratedOptions}, the allow-list of public option keys
 *       of the pinned SDK (options of artefacts this plugin does not declare are not on it), and
 *       any key containing {@code $$} is never accepted. A key that is not on the list REJECTS the
 *       whole launch (same as iOS); it is never forwarded. The JS facade rejects such keys first
 *       (A32), so this is the defence for a caller that bypasses it.</li>
 *   <li>Values are checked against the listed type. An enum is forwarded as its constant NAME
 *       (the SDK resolves it); no enum value is written by hand here.</li>
 *   <li>{@link NdkOptions#CrashSignals} is REQUIRED. There is no default mask (owner decision
 *       pending): its absence is an {@code invalid} launch.</li>
 * </ul>
 */
final class LaunchOptions {
    /** The key that must be present, by SDK symbol. */
    static final String REQUIRED_KEY = NdkOptions.CrashSignals;

    private static final Map<String, String[]> ALLOWED = index();

    private LaunchOptions() {}

    /** Prefix every option key must carry. */
    static final String KEY_PREFIX = "com.bugsee.option.";

    /** Any key containing this marker is never allowed. */
    static final String HIDDEN_MARKER = "$$";

    static boolean isAllowed(final String key) {
        return key != null && !key.contains(HIDDEN_MARKER) && ALLOWED.containsKey(key);
    }

    /** @return the option map, or null when the payload is invalid (malformed, wrong type, no crash-signals, a key outside the allow-list). */
    static Map<String, Serializable> parse(final String optionsJson) {
        final JSONObject json = PayloadJson.parseObject(optionsJson);
        if (json == null) {
            return null;
        }
        final Object required = json.opt(REQUIRED_KEY);
        if (required == null || JSONObject.NULL.equals(required)) {
            return null;
        }
        final Map<String, Serializable> out = new LinkedHashMap<>();
        final Iterator<String> keys = json.keys();
        while (keys.hasNext()) {
            final String key = keys.next();
            final String[] spec = isAllowed(key) ? ALLOWED.get(key) : null;
            if (spec == null) {
                return null;
            }
            final Object raw = json.opt(key);
            if (raw == null || JSONObject.NULL.equals(raw)) {
                if (key.equals(REQUIRED_KEY)) {
                    return null;
                }
                continue;
            }
            final Serializable value = coerce(spec, raw);
            if (value == null) {
                return null;
            }
            out.put(key, value);
        }
        return out;
    }

    private static Serializable coerce(final String[] spec, final Object raw) {
        switch (spec[0]) {
            case "boolean":
                return raw instanceof Boolean ? (Boolean) raw : null;
            case "int": {
                final Long value = PayloadJson.integral(raw);
                if (value == null || value < Integer.MIN_VALUE || value > Integer.MAX_VALUE) {
                    return null;
                }
                return Integer.valueOf(value.intValue());
            }
            case "float": {
                final Double value = PayloadJson.number(raw);
                if (value == null) {
                    return null;
                }
                final float narrowed = value.floatValue();
                return Float.isInfinite(narrowed) || Float.isNaN(narrowed) ? null : Float.valueOf(narrowed);
            }
            case "string":
                return raw instanceof String ? (String) raw : null;
            case "enum": {
                if (!(raw instanceof String)) {
                    return null;
                }
                for (final String name : spec[1].split("\\|")) {
                    if (name.equals(raw)) {
                        return (String) raw;
                    }
                }
                return null;
            }
            default:
                return null;
        }
    }

    private static Map<String, String[]> index() {
        final Map<String, String[]> map = new HashMap<>();
        for (final String[] entry : GeneratedOptions.ENTRIES) {
            map.put(entry[0], new String[] {entry[1], entry[2]});
        }
        return map;
    }
}
