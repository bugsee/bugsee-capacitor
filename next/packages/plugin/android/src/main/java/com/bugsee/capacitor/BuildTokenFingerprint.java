package com.bugsee.capacitor;

import android.content.Context;
import android.content.res.AssetManager;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/**
 * The fingerprint the build recorded of the app token it uploads symbols and build records for (A48). This library's Gradle script writes
 * it, when the build knows a token, as one asset of the app; the facade compares it with the token the app launches with. It is a
 * one-way tag (the first 8 bytes of the SHA-256 of the token, 16 lower-case hex characters): the token is never in the app, on the bridge
 * or in a log.
 */
final class BuildTokenFingerprint {
    /** The asset the Gradle script writes. */
    static final String ASSET_NAME = "bugsee_build_token_fingerprint.txt";

    private static final int MAX_BYTES = 64;

    private BuildTokenFingerprint() {}

    /** The fingerprint recorded in the app, or the empty string when there is none or it is not a fingerprint. Never throws. */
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
            // No such asset (the normal case: the build recorded nothing) or an unreadable one.
            return "";
        }
    }

    /** The text as a fingerprint (surrounding whitespace and upper case tolerated), or the empty string for anything else. */
    static String parse(final String text) {
        if (text == null) {
            return "";
        }
        final String value = text.trim().toLowerCase(java.util.Locale.ROOT);
        if (value.length() != 16) {
            return "";
        }
        for (int i = 0; i < value.length(); i++) {
            final char c = value.charAt(i);
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) {
                return "";
            }
        }
        return value;
    }
}
