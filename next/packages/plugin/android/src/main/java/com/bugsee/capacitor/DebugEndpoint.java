package com.bugsee.capacitor;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Bundle;

import java.net.URI;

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
            super(null, null, false, false);
        }
    }

    private DebugEndpoint() {}

    /** The endpoint to send, or null when the app has none or is not a debuggable build. Throws {@link Invalid} for a bad value. */
    static String configured(final Context context) throws Invalid {
        final String raw;
        final boolean debuggable;
        try {
            final ApplicationInfo own = context.getApplicationInfo();
            debuggable = own != null && (own.flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
            if (!debuggable) {
                return null;
            }
            final PackageManager manager = context.getPackageManager();
            final ApplicationInfo withMeta = manager == null ? null
                    : manager.getApplicationInfo(context.getPackageName(), PackageManager.GET_META_DATA);
            final Bundle meta = withMeta == null ? null : withMeta.metaData;
            final Object value = meta == null ? null : meta.get(META_DATA_KEY);
            raw = value == null ? null : value.toString();
        } catch (final Throwable t) {
            // Cannot read the app's own metadata: nothing is configured.
            return null;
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
     * An absolute http(s) URL with a host, no user info, query or fragment; trailing slashes and API-version segments on the path
     * are removed. Null for an empty value; {@link Invalid} for anything else that does not fit.
     */
    static String normalize(final String raw) throws Invalid {
        final String text = raw.trim();
        if (text.isEmpty()) {
            return null;
        }
        final URI uri;
        try {
            uri = new URI(text);
        } catch (final Exception e) {
            throw new Invalid();
        }
        final String scheme = uri.getScheme();
        // The authority is parsed here: java.net.URI leaves the host null for a name such as one with an underscore, which the other platform and the script accept.
        final String authority = uri.getRawAuthority();
        final java.util.regex.Matcher parts = authority == null ? null
                : java.util.regex.Pattern.compile("([A-Za-z0-9._-]+|\\[[0-9A-Fa-f:.]+\\])(:[0-9]{1,5})?").matcher(authority);
        if (scheme == null || !(scheme.equalsIgnoreCase("http") || scheme.equalsIgnoreCase("https"))
                || parts == null || !parts.matches() || uri.getRawQuery() != null || uri.getRawFragment() != null
                || text.indexOf('?') >= 0 || text.indexOf('#') >= 0) {
            throw new Invalid();
        }
        String path = uri.getRawPath() == null ? "" : uri.getRawPath();
        String before;
        do {
            before = path;
            path = path.replaceAll("/+$", "");
            if (path.endsWith("/v2")) {
                path = path.substring(0, path.length() - 3);
            }
        } while (!path.equals(before));
        final String port = parts.group(2) == null ? "" : parts.group(2);
        final String host = parts.group(1);
        return scheme.toLowerCase(java.util.Locale.ROOT) + "://" + host + port + path;
    }
}
