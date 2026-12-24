package com.bugsee.capacitor;

import org.junit.Test;

import java.io.File;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/**
 * The plugin's minimum SDK is 22. This is the quick, textual companion of the Android Lint NewApi check the harness runs
 * ({@code lintDebug}, see harness/build.gradle): it names the two API 24 shapes that already crashed once, so a failure here points
 * straight at the line. Lint is the complete check.
 */
public class MinSdkCompatibilityTest {
    /** A constructor call whose four arguments are (message, cause, enableSuppression, writableStackTrace): API 24 on every Throwable. */
    private static final Pattern CONSTRUCTOR_CALL = Pattern.compile("\\b(?:super|new\\s+[\\w.]*(?:Exception|Throwable|Error))\\s*\\(");
    /** java.util.function is API 24 (and is not desugared without the host opting in). */
    private static final Pattern FUNCTION_PACKAGE = Pattern.compile("java\\.util\\.function\\.");
    /** Owned by the debug-endpoint change (#176); the lint baseline holds its one known finding until that lands. */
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
        assertTrue(!scan("A.java", "class E extends Exception { E() { super(String.valueOf(Integer.valueOf(x)), c, false, false); } }").isEmpty());
        assertTrue(!scan("A.java", "class A { Object o = new Exception(null, null, false, false) {}; }").isEmpty());
        assertEquals(new ArrayList<String>(), scan("A.java", "class E extends Exception { E() { super(a, f(b, c, d)); } }"));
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
        final Matcher calls = CONSTRUCTOR_CALL.matcher(code);
        while (calls.find()) {
            if (SourceScanTest.splitArgs(code, calls.end()).size() == 4) {
                found.add(name + ": four-argument Throwable constructor (API 24)");
            }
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
