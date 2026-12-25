package com.bugsee.capacitor;

import com.bugsee.library.contracts.appearance.ReportAppearance;

import java.util.Locale;

/**
 * The report dialog colors (A49): the wrapper's camelCase names and the SDK's public {@code ReportAppearance} key of each. Every name has
 * an Android key. A color crosses the bridge as {@code #rrggbbaa} (alpha last); the SDK takes a packed ARGB int.
 */
final class ReportColors {
    private ReportColors() {
    }

    /** The names in the order the plugin sets and reads them; one entry per name, the key at the same index in {@link #KEYS}. */
    static final String[] NAMES = {
            "actionBarColor",
            "editTextBackgroundColor",
            "versionColor",
            "textColor",
            "hintColor",
            "backgroundColor",
            "actionBarTextColor",
            "actionBarButtonBackgroundClickedColor",
            "severityLabelActiveColor",
    };

    static final String[] KEYS = {
            ReportAppearance.ActionBarColor,
            ReportAppearance.EditTextBackgroundColor,
            ReportAppearance.VersionColor,
            ReportAppearance.TextColor,
            ReportAppearance.HintColor,
            ReportAppearance.BackgroundColor,
            ReportAppearance.ActionBarTextColor,
            ReportAppearance.ActionBarButtonBackgroundClickedColor,
            ReportAppearance.SeverityLabelActiveColor,
    };

    /** The index of {@code name}, or -1. */
    static int indexOf(final String name) {
        for (int i = 0; i < NAMES.length; i++) {
            if (NAMES[i].equals(name)) {
                return i;
            }
        }
        return -1;
    }

    /** The packed ARGB int of exactly {@code #rrggbbaa} (lowercase hex, as the facade sends it), or null for any other text. */
    static Integer parse(final Object text) {
        if (!(text instanceof String)) {
            return null;
        }
        final String s = (String) text;
        if (s.length() != 9 || s.charAt(0) != '#') {
            return null;
        }
        long rgba = 0L;
        for (int i = 1; i < 9; i++) {
            final int digit = Character.digit(s.charAt(i), 16);
            // Character.digit also accepts upper case and non-ASCII digits: only 0-9 and a-f are the wire form.
            final char c = s.charAt(i);
            if (digit < 0 || !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) {
                return null;
            }
            rgba = (rgba << 4) | digit;
        }
        final int r = (int) ((rgba >> 24) & 0xff);
        final int g = (int) ((rgba >> 16) & 0xff);
        final int b = (int) ((rgba >> 8) & 0xff);
        final int a = (int) (rgba & 0xff);
        return Integer.valueOf((a << 24) | (r << 16) | (g << 8) | b);
    }

    /** {@code #rrggbbaa} of a packed ARGB int. */
    static String format(final int argb) {
        return String.format(Locale.US, "#%02x%02x%02x%02x", (argb >> 16) & 0xff, (argb >> 8) & 0xff, argb & 0xff, (argb >>> 24) & 0xff);
    }
}
