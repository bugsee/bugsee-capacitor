package com.bugsee.capacitor;

import java.util.Collection;
import java.util.Map;

/**
 * The launch options as the plugin reads them back (A42): one JSON object text. Top-level keys that are internal (contain {@code $$})
 * or are the iOS wrapper identification map are left out; a number is written as its decimal (a 32-bit float as its shortest decimal, so
 * {@code 0.1f} reads {@code 0.1}); an enum is written as its constant NAME; nested maps and collections are kept. A value with no JSON
 * form (null, a non-finite number, a byte array, an unknown object, nesting deeper than {@link #MAX_DEPTH}) is left out; other arrays, collections and
 * number types are kept.
 * Nothing is read from an exception.
 */
final class ReportedOptions {
    /** A top-level key containing this marker is internal and never reported. */
    static final String HIDDEN_MARKER = "$$";
    /** The map iOS adds to identify the wrapper; never reported. */
    static final String WRAPPER_INFO_KEY = "wrapper_info";
    static final int MAX_DEPTH = 8;

    private ReportedOptions() {}

    static String toObjectText(final Map<?, ?> options) {
        final StringBuilder sb = new StringBuilder();
        object(sb, options, 0, true);
        return sb.toString();
    }

    private static void object(final StringBuilder sb, final Map<?, ?> map, final int depth, final boolean top) {
        sb.append('{');
        boolean first = true;
        for (final Map.Entry<?, ?> entry : map.entrySet()) {
            if (!(entry.getKey() instanceof String)) {
                continue;
            }
            final String key = (String) entry.getKey();
            if (top && (key.contains(HIDDEN_MARKER) || key.equals(WRAPPER_INFO_KEY))) {
                continue;
            }
            final String value = value(entry.getValue(), depth + 1);
            if (value == null) {
                continue;
            }
            if (!first) {
                sb.append(',');
            }
            first = false;
            sb.append(ScalarJson.quote(key)).append(':').append(value);
        }
        sb.append('}');
    }

    /** The JSON text of {@code value}, or null when it has no JSON form. */
    static String value(final Object value, final int depth) {
        if (value == null || depth > MAX_DEPTH) {
            return null;
        }
        if (value instanceof Enum) {
            return ScalarJson.quote(((Enum<?>) value).name());
        }
        if (value instanceof Float) {
            final float f = (Float) value;
            // The shortest decimal that reads back as this float: 0.1f is 0.1, not 0.10000000149011612.
            return Float.isNaN(f) || Float.isInfinite(f) ? null : Double.toString(shortest(f));
        }
        if (value instanceof Map) {
            final StringBuilder sb = new StringBuilder();
            object(sb, (Map<?, ?>) value, depth, false);
            return sb.toString();
        }
        if (value instanceof Collection) {
            return array(((Collection<?>) value).toArray(), depth);
        }
        if (value instanceof Object[]) {
            return array((Object[]) value, depth);
        }
        if (value instanceof byte[]) {
            return null; // bytes have no option form (iOS drops Data too)
        }
        if (value.getClass().isArray()) {
            // An array of primitives: boxed one element at a time.
            final int length = java.lang.reflect.Array.getLength(value);
            final Object[] boxed = new Object[length];
            for (int i = 0; i < length; i++) {
                boxed[i] = java.lang.reflect.Array.get(value, i);
            }
            return array(boxed, depth);
        }
        final String scalar = ScalarJson.toText(value);
        if (scalar == null && value instanceof Number) {
            // Any other number type (BigDecimal, BigInteger, ...): its double, as iOS reads a decimal number.
            final double d = ((Number) value).doubleValue();
            return Double.isNaN(d) || Double.isInfinite(d) ? null : Double.toString(d);
        }
        return scalar;
    }

    /** The double with the fewest significant digits that still reads back as the same float (Float.toString is not always the shortest). */
    static double shortest(final float f) {
        for (int digits = 1; digits <= 9; digits++) {
            final String text = String.format(java.util.Locale.ROOT, "%." + (digits - 1) + "e", f);
            if (Float.parseFloat(text) == f) {
                return Double.parseDouble(text);
            }
        }
        return Double.parseDouble(Float.toString(f));
    }

    private static String array(final Object[] items, final int depth) {
        final StringBuilder sb = new StringBuilder("[");
        boolean first = true;
        for (final Object item : items) {
            final String text = value(item, depth + 1);
            if (text == null) {
                continue;
            }
            if (!first) {
                sb.append(',');
            }
            first = false;
            sb.append(text);
        }
        return sb.append(']').toString();
    }
}
