package com.bugsee.capacitor;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/** The facts the wrapper reports about itself . Immutable. */
final class WrapperIdentity {
    /**
     * The ONE native constant holding the wrapper type. Final (owner decision): it is what the
     * backend processes. A root test asserts the three copies (TS, Android, iOS) agree.
     */
    static final String WRAPPER_TYPE = "capacitor";

    /** Guarded by a JVM test against packages/plugin/package.json. */
    static final String WRAPPER_VERSION = "0.0.0";

    static final String UNKNOWN = "unknown";

    /**
     * Context key: the version of the native Capacitor runtime (@capacitor/android). Native adds it itself (the build records it); JS never
     * sends it, and any JS value for it is replaced. A root test asserts the copies (TS, Android, iOS) agree.
     */
    static final String CONTEXT_CAPACITOR_NATIVE = "capacitor-native";

    final String type;
    final String version;
    final String build;
    final Map<String, String> context;

    WrapperIdentity(final String type, final String version, final String build, final Map<String, String> context) {
        this.type = orUnknown(type);
        this.version = orUnknown(version);
        this.build = orUnknown(build);
        final Map<String, String> copy = new LinkedHashMap<>();
        if (context != null) {
            for (final Map.Entry<String, String> entry : context.entrySet()) {
                // Non-string values are dropped by the caller; a null never reaches the SDK.
                if (entry.getKey() != null && entry.getValue() != null) {
                    copy.put(entry.getKey(), entry.getValue());
                }
            }
        }
        this.context = Collections.unmodifiableMap(copy);
    }

    /** What native registers at the earliest moment: type and version, build unknown, an empty context (the registry adds the native-known facts). */
    static WrapperIdentity initial() {
        return new WrapperIdentity(WRAPPER_TYPE, WRAPPER_VERSION, UNKNOWN, null);
    }

    /** This identity with {@code facts} laid over its context: native-known facts win over what JS sent. */
    WrapperIdentity withFacts(final Map<String, String> facts) {
        if (facts == null || facts.isEmpty()) {
            return this;
        }
        final Map<String, String> merged = new LinkedHashMap<>(context);
        merged.putAll(facts);
        return new WrapperIdentity(type, version, build, merged);
    }

    private static String orUnknown(final String value) {
        return value == null || value.isEmpty() ? UNKNOWN : value;
    }
}
