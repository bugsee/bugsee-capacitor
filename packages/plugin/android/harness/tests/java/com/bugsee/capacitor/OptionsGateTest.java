package com.bugsee.capacitor;

import com.bugsee.library.contracts.options.NdkOptions;
import com.bugsee.library.contracts.options.Options;

import org.junit.Test;

import java.io.Serializable;
import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

/** The launch-option allow-list: self-contained shape checks, an ABI check against the AAR, and the gate rules. */
public class OptionsGateTest {
    private static final String CRASH = NdkOptions.CrashSignals;
    private static final java.util.Set<String> TYPES =
            new HashSet<>(Arrays.asList("boolean", "int", "float", "string", "enum"));
    /** The Android leak-detection options of the published manifest (forwarded; not constants of the AARs the plugin declares). */
    private static final java.util.List<String> LEAK_OPTIONS = Arrays.asList(
            "com.bugsee.option.detect.memory_leaks", "com.bugsee.option.detect.memory_leaks.deep_sample_rate",
            "com.bugsee.option.detect.memory_leaks.mode", "com.bugsee.option.detect.thread_leaks");
    /** A synthetic internal key: the gate must reject the marker generically, whatever the name. */
    private static final String SYNTHETIC_HIDDEN = "com.bugsee.option.$$internal-example";

    @Test
    public void theAllowListHasTheExpectedShape() {
        assertEquals("entry count is pinned: a change must be a deliberate regeneration", 86, GeneratedOptions.ENTRIES.length);
        final Set<String> seen = new HashSet<>();
        String previous = "";
        for (final String[] e : GeneratedOptions.ENTRIES) {
            assertEquals(3, e.length);
            assertTrue(e[0], e[0].startsWith(LaunchOptions.KEY_PREFIX));
            assertFalse("no internal keys in the list: " + e[0], e[0].contains(LaunchOptions.HIDDEN_MARKER));
            assertTrue(e[0], seen.add(e[0]));
            assertTrue("sorted: " + e[0], e[0].compareTo(previous) > 0);
            previous = e[0];
            assertTrue(e[0] + " type " + e[1], TYPES.contains(e[1]));
            assertEquals("only enums carry constant names: " + e[0], "enum".equals(e[1]), !e[2].isEmpty());
        }
        assertTrue(seen.contains(CRASH));
    }

    @Test
    public void everyAllowedKeyIsAConstantOfThePinnedArtefacts() throws Exception {
        final Set<String> sdkKeys = new HashSet<>();
        for (final Class<?> c : new Class<?>[] {Options.class, NdkOptions.class}) {
            for (final Field f : c.getFields()) {
                if (Modifier.isStatic(f.getModifiers()) && f.getType() == String.class) {
                    sdkKeys.add((String) f.get(null));
                }
            }
        }
        for (final String[] e : GeneratedOptions.ENTRIES) {
            // The leak-detection options belong to a module the plugin does not declare: they are in the published manifest, not in these AARs.
            assertTrue(e[0] + " is not an SDK constant in the pinned AAR", sdkKeys.contains(e[0]) || LEAK_OPTIONS.contains(e[0]));
        }
    }

    @Test
    public void everyPublicOptionConstantOfThePinnedArtefactsIsAllowed() throws Exception {
        final Set<String> allowed = new HashSet<>();
        for (final String[] e : GeneratedOptions.ENTRIES) {
            allowed.add(e[0]);
        }
        final java.util.List<String> missing = new java.util.ArrayList<>();
        for (final Class<?> c : new Class<?>[] {Options.class, NdkOptions.class}) {
            for (final Field f : c.getFields()) {
                if (Modifier.isStatic(f.getModifiers()) && f.getType() == String.class) {
                    final String key = (String) f.get(null);
                    if (key != null && key.startsWith(LaunchOptions.KEY_PREFIX) && !key.contains(LaunchOptions.HIDDEN_MARKER)
                            && !allowed.contains(key)) {
                        missing.add(key);
                    }
                }
            }
        }
        java.util.Collections.sort(missing);
        assertEquals("public option constants missing from GeneratedOptions (regenerate it)", java.util.Collections.emptyList(), missing);
    }

    @Test
    public void theMemoryLimitExitOptionIsForwardedAsABoolean() {
        final Map<String, Serializable> options = parse("\"com.bugsee.option.detect.exit.memory_limit\":false");
        assertNotNull(options);
        assertEquals(Boolean.FALSE, options.get("com.bugsee.option.detect.exit.memory_limit"));
    }

    @Test
    public void internalKeysAreRejectedGenericallyAndForeignKeysAreNotAllowed() {
        assertFalse(LaunchOptions.isAllowed(SYNTHETIC_HIDDEN));
        assertFalse(LaunchOptions.isAllowed("com.bugsee.option.x$$y"));
        assertFalse(LaunchOptions.isAllowed(null));
        assertFalse(LaunchOptions.isAllowed("not.a.bugsee.key"));
        for (final String leak : LEAK_OPTIONS) {
            assertTrue(leak, LaunchOptions.isAllowed(leak));
        }
        assertTrue(LaunchOptions.isAllowed(CRASH));
        assertTrue(LaunchOptions.isAllowed("com.bugsee.option.detect.crash-ndk"));
    }

    private static Map<String, Serializable> parse(final String body) {
        return LaunchOptions.parse("{\"" + CRASH + "\":128" + (body.isEmpty() ? "" : "," + body) + "}");
    }

    @Test
    @SuppressWarnings("unchecked")
    public void theInternalMarkerRuleHoldsEvenIfAnInternalKeyEverReachedTheList() throws Exception {
        final Field f = LaunchOptions.class.getDeclaredField("ALLOWED");
        f.setAccessible(true);
        final Map<String, String[]> allowed = (Map<String, String[]>) f.get(null);
        allowed.put(SYNTHETIC_HIDDEN, new String[] {"string", ""});
        try {
            assertFalse(LaunchOptions.isAllowed(SYNTHETIC_HIDDEN));
            assertNull("an internal key rejects the launch even if listed", LaunchOptions.parse("{\"" + CRASH + "\":1,\"" + SYNTHETIC_HIDDEN + "\":\"x\"}"));
        } finally {
            allowed.remove(SYNTHETIC_HIDDEN);
        }
    }

    @Test
    public void aLaunchPayloadCarryingAnInternalOrUnlistedKeyIsRejectedWhole() {
        for (final String key : new String[] {SYNTHETIC_HIDDEN, "com.bugsee.option.not.a.key", "not-a-prefix-key", "wrapper_info",
                "com.bugsee.option.capture.avplayer"}) {
            assertNull(key, LaunchOptions.parse("{\"" + CRASH + "\":128,\"" + key + "\":\"x\"}"));
        }
        assertNull(LaunchOptions.parse("{\"" + CRASH + "\":128,\"com.bugsee.option.capture.logs\":true,\"com.bugsee.option.not.a.key\":null}"));
    }

    @Test
    public void aFloatOptionThatOverflowsFloatIsRejectedNotForwardedAsInfinity() {
        assertNull(parse("\"com.bugsee.option.capture.screenshot.scale\":1e300"));
        assertNull(parse("\"com.bugsee.option.capture.screenshot.scale\":-1e300"));
        assertEquals(Float.valueOf(0.5f), parse("\"com.bugsee.option.capture.screenshot.scale\":0.5")
                .get("com.bugsee.option.capture.screenshot.scale"));
    }

    @Test
    public void typesAreChecked() {
        assertNotNull(parse("\"com.bugsee.option.capture.logs\":true"));
        assertNull(parse("\"com.bugsee.option.capture.logs\":\"true\""));
        assertNull(parse("\"com.bugsee.option.capture.logs\":1"));
        assertNull(parse("\"com.bugsee.option.config.duration\":1.5"));
        assertNull(parse("\"com.bugsee.option.config.duration\":9999999999"));
        assertEquals(Integer.valueOf(30), parse("\"com.bugsee.option.config.duration\":30").get("com.bugsee.option.config.duration"));
        assertEquals(Float.valueOf(0.5f), parse("\"com.bugsee.option.capture.video.scale\":0.5").get("com.bugsee.option.capture.video.scale"));
        assertNull(parse("\"com.bugsee.option.capture.video.scale\":\"x\""));
        assertEquals("abc", parse("\"com.bugsee.option.performance.upload-mode\":\"abc\"").get("com.bugsee.option.performance.upload-mode"));
        assertNull(parse("\"com.bugsee.option.performance.upload-mode\":5"));
    }

    @Test
    public void enumsAreForwardedAsTheirConstantNamesAndOnlyKnownNamesPass() {
        assertEquals("High", parse("\"com.bugsee.option.capture.video.frame-rate\":\"High\"").get("com.bugsee.option.capture.video.frame-rate"));
        assertNull(parse("\"com.bugsee.option.capture.video.frame-rate\":\"Turbo\""));
        assertNull(parse("\"com.bugsee.option.capture.video.frame-rate\":3"));
        assertNull(parse("\"com.bugsee.option.capture.video.frame-rate\":\"high\""));
    }

    @Test
    public void jsonNullForAnOptionalKeyMeansUnsetAndIsDropped() {
        final Map<String, Serializable> map = parse("\"com.bugsee.option.capture.logs\":null");
        assertNotNull(map);
        assertFalse(map.containsKey("com.bugsee.option.capture.logs"));
        assertEquals(Integer.valueOf(128), map.get(CRASH));
    }

    @Test
    public void crashSignalsMustBeAnInteger() {
        assertNull(LaunchOptions.parse("{\"" + CRASH + "\":\"all\"}"));
        assertNull(LaunchOptions.parse("{\"" + CRASH + "\":1.5}"));
        assertNull("outside the 32-bit range", LaunchOptions.parse("{\"" + CRASH + "\":2147483648}"));
        assertNull("outside the 32-bit range", LaunchOptions.parse("{\"" + CRASH + "\":-2147483649}"));
        assertEquals("a whole number is an integer (the iOS harness pins the same)", Integer.valueOf(63), LaunchOptions.parse("{\"" + CRASH + "\":63.0}").get(CRASH));
        assertNull(LaunchOptions.parse(null));
        assertNull("not a JSON object", LaunchOptions.parse("[]"));
    }

    @Test
    public void theCrashSignalsOptionIsOptionalAndNothingIsInventedForIt() {
        for (final String text : new String[] {"{}", "{\"" + CRASH + "\":null}", "{\"com.bugsee.option.capture.logs\":true}"}) {
            final Map<String, Serializable> options = LaunchOptions.parse(text);
            assertNotNull(text, options);
            assertFalse(text, options.containsKey(CRASH));
        }
    }

    @Test
    public void theLeakDetectionOptionsAreForwardedWithTheirTypesChecked() {
        final Map<String, Serializable> options = LaunchOptions.parse("{\"com.bugsee.option.detect.memory_leaks\":false,"
                + "\"com.bugsee.option.detect.memory_leaks.deep_sample_rate\":0.5,\"com.bugsee.option.detect.memory_leaks.mode\":\"DEEP_EVERYWHERE\","
                + "\"com.bugsee.option.detect.thread_leaks\":true}");
        assertNotNull(options);
        assertEquals(Boolean.FALSE, options.get("com.bugsee.option.detect.memory_leaks"));
        assertEquals(Float.valueOf(0.5f), options.get("com.bugsee.option.detect.memory_leaks.deep_sample_rate"));
        assertEquals("DEEP_EVERYWHERE", options.get("com.bugsee.option.detect.memory_leaks.mode"));
        assertEquals(Boolean.TRUE, options.get("com.bugsee.option.detect.thread_leaks"));
        assertNull(parse("\"com.bugsee.option.detect.thread_leaks\":\"yes\""));
        assertNull(parse("\"com.bugsee.option.detect.memory_leaks.deep_sample_rate\":\"x\""));
        assertNull(parse("\"com.bugsee.option.detect.memory_leaks.mode\":\"Turbo\""));
        assertNull(parse("\"com.bugsee.option.detect.memory_leaks.mode\":\"fast\""));
    }
}
