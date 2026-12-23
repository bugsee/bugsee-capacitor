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

    /** What native registers at the earliest moment: type and version, build unknown, empty context. */
    static WrapperIdentity initial() {
        return new WrapperIdentity(WRAPPER_TYPE, WRAPPER_VERSION, UNKNOWN, null);
    }

    private static String orUnknown(final String value) {
        return value == null || value.isEmpty() ? UNKNOWN : value;
    }
}
