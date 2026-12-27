package com.bugsee.capacitor;

import android.content.Context;
import android.content.res.AssetManager;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * The version of the Capacitor Android runtime the app was built with. Capacitor does not export it at run time, so this library's Gradle
 * script reads it from the installed {@code @capacitor/android} package when the app is built and records it as one asset of the app. The
 * value goes to the SDK in the wrapper context under {@link WrapperIdentity#CONTEXT_CAPACITOR_NATIVE}; "unknown" when the build recorded
 * none (the script found no such package) or the asset is not a version.
 */
final class CapacitorNativeVersion {
    /** The asset the Gradle script writes. */
    static final String ASSET_NAME = "bugsee_capacitor_native_version.txt";

    private static final int MAX_BYTES = 128;
    private static final int MAX_LENGTH = 64;
    private static final Pattern SHAPE = Pattern.compile("[0-9]+\\.[0-9]+\\.[0-9]+(?:[-+][0-9A-Za-z.+-]*)?");

    private CapacitorNativeVersion() {}

    /** The context facts native adds: the runtime version, or "unknown". Never throws, never null. */
    static Map<String, String> facts(final Context context) {
        final String recorded = recorded(context);
        final Map<String, String> facts = new LinkedHashMap<>();
        facts.put(WrapperIdentity.CONTEXT_CAPACITOR_NATIVE, recorded.isEmpty() ? WrapperIdentity.UNKNOWN : recorded);
        return Collections.unmodifiableMap(facts);
    }

    /** The version recorded in the app, or the empty string when there is none or it is not a version. Never throws. */
    static String recorded(final Context context) {
        if (context == null) {
            return "";
        }
        try {
            final AssetManager assets = context.getAssets();
            if (assets == null) {
                return "";
            }
            try (InputStream in = assets.open(ASSET_NAME)) {
                final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                final byte[] chunk = new byte[MAX_BYTES];
                int read;
                while (bytes.size() <= MAX_BYTES && (read = in.read(chunk)) > 0) {
                    bytes.write(chunk, 0, read);
                }
                return parse(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
            }
        } catch (final Throwable t) {
            // No such asset (the build found no Capacitor package) or an unreadable one.
            return "";
        }
    }

    /** The text as a version (surrounding whitespace tolerated: semver with an optional pre-release or build part), or the empty string. */
    static String parse(final String text) {
        if (text == null) {
            return "";
        }
        final String value = text.trim();
        return value.length() <= MAX_LENGTH && SHAPE.matcher(value).matches() ? value : "";
    }
}
