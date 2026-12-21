package com.bugsee.capacitor;

import java.math.BigDecimal;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Strict JSON handling for the data calls (A29): the JSON text of ONE scalar (string, finite
 * number, boolean) and of a flat object of scalars. Unlike a lenient parser it accepts nothing but
 * JSON: no unquoted words, no single quotes, no NaN or Infinity, no leading zeros, no trailing text.
 * An integral number in the 64-bit range is a {@link Long}; every other finite number a
 * {@link Double}. Invalid input yields null; no text from the input is ever kept.
 */
final class ScalarJson {
    private static final Object BAD = new Object();

    private final String text;
    private int pos;

    private ScalarJson(final String text) {
        this.text = text;
    }

    /** The scalar the whole text denotes (String, Long, Double or Boolean), or null when it is not exactly one scalar. */
    static Object parseScalar(final Object json) {
        if (!(json instanceof String)) {
            return null;
        }
        final ScalarJson p = new ScalarJson((String) json);
        p.skipWhitespace();
        final Object value = p.scalar();
        p.skipWhitespace();
        return value == BAD || p.pos != p.text.length() ? null : value;
    }

    /** A flat object of scalars (keys in order, a repeated key keeps its last value), or null when the text is anything else. */
    static LinkedHashMap<String, Object> parseFlatObject(final Object json) {
        if (!(json instanceof String)) {
            return null;
        }
        final ScalarJson p = new ScalarJson((String) json);
        p.skipWhitespace();
        if (!p.accept('{')) {
            return null;
        }
        final LinkedHashMap<String, Object> out = new LinkedHashMap<>();
        p.skipWhitespace();
        if (!p.accept('}')) {
            do {
                p.skipWhitespace();
                final Object key = p.string();
                p.skipWhitespace();
                if (key == BAD || !p.accept(':')) {
                    return null;
                }
                p.skipWhitespace();
                final Object value = p.scalar();
                if (value == BAD) {
                    return null;
                }
                out.put((String) key, value);
                p.skipWhitespace();
            } while (p.accept(','));
            if (!p.accept('}')) {
                return null;
            }
        }
        p.skipWhitespace();
        return p.pos == p.text.length() ? out : null;
    }

    /** An array of strings (A31 labels), strict like the rest of this class; null for anything else. */
    static java.util.ArrayList<String> parseStringArray(final Object json) {
        if (!(json instanceof String)) {
            return null;
        }
        final ScalarJson p = new ScalarJson((String) json);
        p.skipWhitespace();
        if (!p.accept('[')) {
            return null;
        }
        final java.util.ArrayList<String> out = new java.util.ArrayList<>();
        p.skipWhitespace();
        if (!p.accept(']')) {
            do {
                p.skipWhitespace();
                final Object item = p.string();
                if (item == BAD) {
                    return null;
                }
                out.add((String) item);
                p.skipWhitespace();
            } while (p.accept(','));
            if (!p.accept(']')) {
                return null;
            }
        }
        p.skipWhitespace();
        return p.pos == p.text.length() ? out : null;
    }

    /** JSON text of a scalar value, or null when the value is not a scalar (a non-finite number included). */
    static String toText(final Object value) {
        if (value instanceof String) {
            return quote((String) value);
        }
        if (value instanceof Boolean || value instanceof Long || value instanceof Integer
                || value instanceof Short || value instanceof Byte) {
            return value.toString();
        }
        if (value instanceof Double || value instanceof Float) {
            final double d = ((Number) value).doubleValue();
            return Double.isNaN(d) || Double.isInfinite(d) ? null : Double.toString(d);
        }
        return null;
    }

    /** JSON text of an object of the scalar entries of {@code map}; entries that are not scalar are left out. */
    static String toObjectText(final Map<?, ?> map) {
        final StringBuilder sb = new StringBuilder("{");
        if (map != null) {
            for (final Map.Entry<?, ?> entry : map.entrySet()) {
                final String value = entry.getKey() instanceof String ? toText(entry.getValue()) : null;
                if (value != null) {
                    if (sb.length() > 1) {
                        sb.append(',');
                    }
                    sb.append(quote((String) entry.getKey())).append(':').append(value);
                }
            }
        }
        return sb.append('}').toString();
    }

    private static String quote(final String s) {
        final StringBuilder sb = new StringBuilder(s.length() + 2).append('"');
        for (int i = 0; i < s.length(); i++) {
            final char c = s.charAt(i);
            switch (c) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                case '\b': sb.append("\\b"); break;
                case '\f': sb.append("\\f"); break;
                default:
                    if (c < 0x20) {
                        sb.append(String.format("\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
            }
        }
        return sb.append('"').toString();
    }

    // ---- parser ----------------------------------------------------------------------------------

    private void skipWhitespace() {
        while (pos < text.length()) {
            final char c = text.charAt(pos);
            if (c != ' ' && c != '\t' && c != '\n' && c != '\r') {
                return;
            }
            pos++;
        }
    }

    private boolean accept(final char c) {
        if (pos < text.length() && text.charAt(pos) == c) {
            pos++;
            return true;
        }
        return false;
    }

    private boolean acceptWord(final String word) {
        if (text.startsWith(word, pos)) {
            pos += word.length();
            return true;
        }
        return false;
    }

    private Object scalar() {
        if (pos >= text.length()) {
            return BAD;
        }
        final char c = text.charAt(pos);
        if (c == '"') {
            return string();
        }
        if (c == 't') {
            return acceptWord("true") ? Boolean.TRUE : BAD;
        }
        if (c == 'f') {
            return acceptWord("false") ? Boolean.FALSE : BAD;
        }
        if (c == '-' || (c >= '0' && c <= '9')) {
            return number();
        }
        return BAD; // null, arrays, objects, words
    }

    private Object string() {
        if (!accept('"')) {
            return BAD;
        }
        final StringBuilder sb = new StringBuilder();
        while (pos < text.length()) {
            final char c = text.charAt(pos++);
            if (c == '"') {
                return sb.toString();
            }
            if (c < 0x20) {
                return BAD;
            }
            if (c != '\\') {
                sb.append(c);
                continue;
            }
            if (pos >= text.length()) {
                return BAD;
            }
            final char e = text.charAt(pos++);
            switch (e) {
                case '"': sb.append('"'); break;
                case '\\': sb.append('\\'); break;
                case '/': sb.append('/'); break;
                case 'b': sb.append('\b'); break;
                case 'f': sb.append('\f'); break;
                case 'n': sb.append('\n'); break;
                case 'r': sb.append('\r'); break;
                case 't': sb.append('\t'); break;
                case 'u':
                    if (pos + 4 > text.length()) {
                        return BAD;
                    }
                    int code = 0;
                    for (int i = 0; i < 4; i++) {
                        final int digit = Character.digit(text.charAt(pos + i), 16);
                        if (digit < 0) {
                            return BAD;
                        }
                        code = code * 16 + digit;
                    }
                    pos += 4;
                    sb.append((char) code);
                    break;
                default:
                    return BAD;
            }
        }
        return BAD; // unterminated
    }

    private Object number() {
        final int start = pos;
        accept('-');
        if (accept('0')) {
            // no leading zeros
        } else if (!digits()) {
            return BAD;
        }
        boolean integral = true;
        if (accept('.')) {
            integral = false;
            if (!digits()) {
                return BAD;
            }
        }
        if (pos < text.length() && (text.charAt(pos) == 'e' || text.charAt(pos) == 'E')) {
            integral = false;
            pos++;
            if (!accept('+')) {
                accept('-');
            }
            if (!digits()) {
                return BAD;
            }
        }
        final String literal = text.substring(start, pos);
        try {
            if (integral) {
                try {
                    return Long.parseLong(literal);
                } catch (final NumberFormatException tooBig) {
                    return finite(Double.parseDouble(literal));
                }
            }
            final double d = Double.parseDouble(literal);
            if (Double.isInfinite(d) || Double.isNaN(d)) {
                return BAD;
            }
            if (d == Math.rint(d) && Math.abs(d) < 9.3e18) {
                try {
                    return new BigDecimal(literal).longValueExact();
                } catch (final ArithmeticException notAnExactLong) {
                    return d;
                }
            }
            return d;
        } catch (final NumberFormatException unreachable) {
            return BAD;
        }
    }

    private static Object finite(final double d) {
        return Double.isInfinite(d) || Double.isNaN(d) ? BAD : (Object) d;
    }

    private boolean digits() {
        final int start = pos;
        while (pos < text.length() && text.charAt(pos) >= '0' && text.charAt(pos) <= '9') {
            pos++;
        }
        return pos > start;
    }
}
