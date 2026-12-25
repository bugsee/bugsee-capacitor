package com.bugsee.capacitor;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Payload handling for the JSON-text fields of the bridge contract. The platform parser is
 * org.json; {@link JSONObject#NULL} is mapped to a Java null; a malformed payload yields null
 * from {@link #parseObject} and the caller turns that into an {@code invalid} reject.
 */
final class PayloadJson {
    private PayloadJson() {}

    /** Parses a JSON object text. Null when absent, malformed, not an object, or followed by garbage. */
    static JSONObject parseObject(final Object text) {
        if (!(text instanceof String)) {
            return null;
        }
        try {
            final JSONTokener tokener = new JSONTokener((String) text);
            final Object value = tokener.nextValue();
            if (!(value instanceof JSONObject)) {
                return null;
            }
            if (tokener.nextClean() != 0) {
                return null;
            }
            return (JSONObject) value;
        } catch (final JSONException e) {
            return null;
        } catch (final RuntimeException e) {
            return null;
        }
    }

    /** The value if it is present and a String; otherwise null (JSON null included). */
    static String string(final JSONObject object, final String key) {
        final Object value = object.opt(key);
        return value instanceof String ? (String) value : null;
    }

    /** The value if it is a finite JSON number; otherwise null. */
    static Double number(final Object value) {
        if (!(value instanceof Number)) {
            return null;
        }
        final double d = ((Number) value).doubleValue();
        if (Double.isNaN(d) || Double.isInfinite(d)) {
            return null;
        }
        return d;
    }

    /** An integral value that fits a long, otherwise null. */
    static Long integral(final Object value) {
        final Double d = number(value);
        if (d == null || d != Math.rint(d) || Math.abs(d) > 9.0e15) {
            return null;
        }
        return d.longValue();
    }

    /** Recursively converts org.json values to plain Java ones; JSONObject.NULL becomes null. */
    static Object toJava(final Object value) {
        if (value == null || JSONObject.NULL.equals(value)) {
            return null;
        }
        if (value instanceof JSONObject) {
            final JSONObject object = (JSONObject) value;
            final Map<String, Object> map = new LinkedHashMap<>();
            final java.util.Iterator<String> keys = object.keys();
            while (keys.hasNext()) {
                final String key = keys.next();
                map.put(key, toJava(object.opt(key)));
            }
            return map;
        }
        if (value instanceof JSONArray) {
            final JSONArray array = (JSONArray) value;
            final List<Object> list = new ArrayList<>(array.length());
            for (int i = 0; i < array.length(); i++) {
                list.add(toJava(array.opt(i)));
            }
            return list;
        }
        return value;
    }
}
