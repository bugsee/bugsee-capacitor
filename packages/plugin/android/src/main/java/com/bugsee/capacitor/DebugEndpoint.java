package com.bugsee.capacitor;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Bundle;

/**
 * A development-only endpoint for the SDK (A44). A host app may carry one manifest {@code <meta-data>} entry, named
 * {@link #META_DATA_KEY}, holding the base URL of another Bugsee backend (a staging or a local one). It is honoured only when the
 * host app is a debuggable build; a release build ignores it. It never comes from JavaScript: an internal ({@code $$}) launch option
 * is still rejected, in every build. The Playground's native preparation step writes the entry from the developer's environment;
 * nothing is committed.
 */
final class DebugEndpoint {
    /** The manifest meta-data name. */
    static final String META_DATA_KEY = "com.bugsee.capacitor.DEBUG_ENDPOINT";

    /** The SDK option the value is sent under. The SDK appends its own API version. */
    static final String OPTION_KEY = LaunchOptions.KEY_PREFIX + LaunchOptions.HIDDEN_MARKER + "ENDPOINT";

    /** The configuration is present but not usable: the launch is refused rather than sent to the default backend. */
    static final class Invalid extends Exception {
        private static final long serialVersionUID = 1L;

        Invalid() {
            // The two-argument constructor exists on every API level (the four-argument one needs API 24; the minimum here is 22).
            super((String) null, (Throwable) null);
        }

        @Override
        public synchronized Throwable fillInStackTrace() {
            return this;
        }
    }

    /**
     * The app's own flags or metadata could not be read, so whether a development endpoint is configured is unknown. Carries nothing (the
     * diagnostic line is written where the failure is caught).
     */
    static final class Unreadable extends Exception {
        private static final long serialVersionUID = 1L;

        Unreadable() {
            // The two-argument constructor exists on every API level (the four-argument one needs API 24; the minimum here is 22).
            super((String) null, (Throwable) null);
        }

        @Override
        public synchronized Throwable fillInStackTrace() {
            return this;
        }
    }

    private DebugEndpoint() {}

    /**
     * The endpoint to send, or null when the app has none or is not a debuggable build. Throws {@link Invalid} for a bad value, and
     * {@link Unreadable} when the app's own flags or metadata cannot be read: then it is not known whether an override is configured, so
     * the launch is refused rather than sent to the default backend.
     */
    static String configured(final Context context) throws Invalid, Unreadable {
        final String raw;
        try {
            final ApplicationInfo own = context.getApplicationInfo();
            if (own == null) {
                throw new IllegalStateException();
            }
            if ((own.flags & ApplicationInfo.FLAG_DEBUGGABLE) == 0) {
                return null;
            }
            final PackageManager manager = context.getPackageManager();
            final ApplicationInfo withMeta = manager == null ? null
                    : manager.getApplicationInfo(context.getPackageName(), PackageManager.GET_META_DATA);
            if (withMeta == null) {
                throw new IllegalStateException();
            }
            // An app with no meta-data at all has configured nothing; a Bundle that cannot be read throws below.
            final Bundle meta = withMeta.metaData;
            final Object value = meta == null ? null : meta.get(META_DATA_KEY);
            raw = value == null ? null : value.toString();
        } catch (final Throwable t) {
            Diag.failure("launch.endpoint", t.getClass());
            throw new Unreadable();
        }
        return resolve(raw, true);
    }

    /** The pure rule: not debuggable gives null whatever the value; otherwise the normalised value. */
    static String resolve(final String raw, final boolean debuggable) throws Invalid {
        if (!debuggable || raw == null) {
            return null;
        }
        return normalize(raw);
    }

    /**
     * The one grammar all three validators share (the Playground script, this class, the iOS twin): an ASCII http(s) URL, a host (a name of
     * letters, digits, dot, dash and underscore, or a bracketed IPv6 literal), an optional port of 1 to 65535, and a path of valid
     * characters and percent escapes. No user info, query, fragment, space or backslash can match.
     */
    private static final java.util.regex.Pattern GRAMMAR = java.util.regex.Pattern.compile(
            "([Hh][Tt][Tt][Pp][Ss]?)://([A-Za-z0-9._-]+|\\[[0-9A-Fa-f:.]+\\])(?::([0-9]{1,5}))?((?:/(?:[A-Za-z0-9._~!$&'()*+,;=:@-]|%[0-9A-Fa-f]{2})*)*)");

    /**
     * The base URL with trailing slashes and API-version segments on the path removed. Null for an empty value (spaces, tabs and line
     * breaks around it are ignored); {@link Invalid} for anything else that does not fit the grammar.
     */
    static String normalize(final String raw) throws Invalid {
        final String text = raw.replaceAll("^[ \\t\\r\\n]+|[ \\t\\r\\n]+$", "");
        if (text.isEmpty()) {
            return null;
        }
        final java.util.regex.Matcher parts = GRAMMAR.matcher(text);
        if (!parts.matches()) {
            throw new Invalid();
        }
        int port = -1;
        if (parts.group(3) != null) {
            port = Integer.parseInt(parts.group(3));
            if (port < 1 || port > 65535) {
                throw new Invalid();
            }
        }
        String path = parts.group(4);
        String before;
        do {
            before = path;
            path = path.replaceAll("/+$", "");
            if (path.endsWith("/v2")) {
                path = path.substring(0, path.length() - 3);
            }
        } while (!path.equals(before));
        return parts.group(1).toLowerCase(java.util.Locale.ROOT) + "://" + parts.group(2) + (port < 0 ? "" : ":" + port) + path;
    }
}
