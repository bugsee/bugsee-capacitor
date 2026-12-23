package com.bugsee.capacitor;

import org.junit.Test;

import java.io.File;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.regex.Pattern;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/**
 * The plugin's minimum SDK is 22. This is the quick, textual companion of the Android Lint NewApi check the harness runs
 * ({@code lintDebug}, see harness/build.gradle): it names the two API 24 shapes that already crashed once, so a failure here points
 * straight at the line. Lint is the complete check.
 */
public class MinSdkCompatibilityTest {
    /** The four-argument Throwable constructors (message, cause, enableSuppression, writableStackTrace) exist from API 24. */
    private static final Pattern FOUR_ARGUMENT_SUPER = Pattern.compile("\\bsuper\\s*\\([^;()]*(?:\\([^()]*\\)[^;()]*)*,[^;]*,[^;]*,[^;]*\\)\\s*;");
    /** java.util.function is API 24 (and is not desugared without the host opting in). */
    private static final Pattern FUNCTION_PACKAGE = Pattern.compile("java\\.util\\.function\\.");
    /** Owned by the debug-endpoint change (#113); the lint baseline holds its one known finding until that lands. */
    private static final List<String> NOT_SCANNED = Arrays.asList("DebugEndpoint.java");

    @Test
    public void shippedSourcesUseNoApi24Shapes() {
        final List<File> files = new ArrayList<>();
        collect(new File(TestSupport.pluginAndroidDir(), "src/main/java"), files);
        assertTrue(files.size() >= 10);
        final List<String> found = new ArrayList<>();
        for (final File f : files) {
            if (NOT_SCANNED.contains(f.getName())) {
                continue;
            }
            found.addAll(scan(f.getName(), TestSupport.read(f)));
        }
        assertEquals(new ArrayList<String>(), found);
    }

    @Test
    public void theScannerCatchesEachShape() {
        assertTrue(!scan("A.java", "class E extends Exception { E() { super(null, null, false, false); } }").isEmpty());
        assertTrue(!scan("A.java", "class E extends Exception { E() { super(m(a, b), c, false, false); } }").isEmpty());
        assertTrue(!scan("A.java", "class A { java.util.function.Supplier<String> s; }").isEmpty());
        assertEquals(new ArrayList<String>(), scan("A.java", "class E extends Exception { E() { super(m(a, b), c); } }"));
        assertEquals(new ArrayList<String>(), scan("A.java", "class E extends Exception { E() { super(); } }"));
        assertEquals(new ArrayList<String>(), scan("A.java", "class A { /* java.util.function.Supplier */ }"));
    }

    @Test
    public void theOpenErrorCarriesItsErrnoAndNoStackTrace() {
        final CreatedReportBridge.FileAccess.OpenError e = new CreatedReportBridge.FileAccess.OpenError(13);
        assertEquals(13, e.errno);
        assertEquals(0, e.getStackTrace().length);
        assertEquals(null, e.getMessage());
        assertEquals(null, e.getCause());
    }

    static List<String> scan(final String name, final String source) {
        final String code = SourceScanTest.stripCommentsAndStrings(source);
        final List<String> found = new ArrayList<>();
        if (FOUR_ARGUMENT_SUPER.matcher(code).find()) {
            found.add(name + ": four-argument Throwable constructor (API 24)");
        }
        if (FUNCTION_PACKAGE.matcher(code).find()) {
            found.add(name + ": java.util.function (API 24)");
        }
        return found;
    }

    private static void collect(final File dir, final List<File> out) {
        final File[] children = dir.listFiles();
        if (children == null) {
            return;
        }
        for (final File c : children) {
            if (c.isDirectory()) {
                collect(c, out);
            } else if (c.getName().endsWith(".java")) {
                out.add(c);
            }
        }
    }
}
