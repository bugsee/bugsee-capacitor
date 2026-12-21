package com.bugsee.capacitor;

import org.junit.Test;

import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/**
 * KNOWN GAPS of this scanner (it is a textual scan of android/src/main/java, not a data-flow
 * analysis; it narrows the risk, it does not prove absence):
 * <ul>
 *   <li>A user value or native text routed through a variable that is not a caught exception
 *       (for example a payload string concatenated into a Diag operation name) is not detected.</li>
 *   <li>Aliasing a caught exception ({@code Throwable x = t;}) and stringifying {@code x} is not
 *       detected, nor is passing it to another method that logs.</li>
 *   <li>Reflection, lambdas that capture an exception, and exceptions rethrown into code outside
 *       this package are not followed. Text that Capacitor itself logs (see amendment A13: it logs
 *       plugin payloads in debug builds) is out of reach.</li>
 *   <li>Comments and string literals are stripped before scanning, so a banned call hidden in a
 *       string-built reflective invocation is invisible.</li>
 *   <li>Detected: exception text/stack access, any Log or Capacitor Logger call, System.out/err,
 *       {@code reject(...)} with anything but exactly (null, code), a caught exception stringified
 *       or concatenated, and a Diag call that passes a caught exception other than {@code e.getClass()}.</li>
 * </ul>
 *
 * Nothing from a native exception message or a user value may reach a reject or a
 * log. This scans OUR OWN shipped sources (android/src/main) and fails on the patterns that
 * would carry one. {@link #scan} is also exercised on known-bad snippets so the scanner itself
 * cannot rot into a no-op.
 */
public class SourceScanTest {
    private static final Pattern CATCH = Pattern.compile("catch\\s*\\(\\s*(?:final\\s+)?[\\w.| ]+?\\s+(\\w+)\\s*\\)");

    static String stripCommentsAndStrings(final String src) {
        final StringBuilder out = new StringBuilder();
        int i = 0;
        final int n = src.length();
        while (i < n) {
            final char c = src.charAt(i);
            if (c == '/' && i + 1 < n && src.charAt(i + 1) == '/') {
                while (i < n && src.charAt(i) != '\n') {
                    i++;
                }
            } else if (c == '/' && i + 1 < n && src.charAt(i + 1) == '*') {
                i += 2;
                while (i + 1 < n && !(src.charAt(i) == '*' && src.charAt(i + 1) == '/')) {
                    i++;
                }
                i += 2;
            } else if (c == '"') {
                out.append("\"\"");
                i++;
                while (i < n && src.charAt(i) != '"') {
                    i += src.charAt(i) == '\\' ? 2 : 1;
                }
                i++;
            } else {
                out.append(c);
                i++;
            }
        }
        return out.toString();
    }

    /** @return the violations found in one file's source. */
    static List<String> scan(final String fileName, final String rawSource) {
        final String src = stripCommentsAndStrings(rawSource);
        final List<String> bad = new ArrayList<>();
        final boolean isDiag = fileName.equals("Diag.java");

        if (Pattern.compile("\\.(getMessage|getLocalizedMessage|printStackTrace|getStackTrace|fillInStackTrace)\\s*\\(").matcher(src).find()) {
            bad.add("exception text / stack access");
        }
        if (!isDiag && (Pattern.compile("\\bLog\\s*\\.\\s*\\w+\\s*\\(").matcher(src).find() || src.contains("android.util.Log"))) {
            bad.add("android.util.Log outside Diag");
        }
        if (Pattern.compile("System\\s*\\.\\s*(out|err)").matcher(src).find()) {
            bad.add("System.out/err");
        }
        if (Pattern.compile("\\bLogger\\s*\\.\\s*\\w+\\s*\\(").matcher(src).find() || src.contains("com.getcapacitor.Logger")) {
            bad.add("Capacitor Logger call");
        }
        final Matcher rejects = Pattern.compile("\\.reject\\s*\\(").matcher(src);
        while (rejects.find()) {
            final List<String> args = splitArgs(src, rejects.end());
            if (args.size() != 2 || !args.get(0).trim().equals("null")) {
                bad.add("reject must be exactly (null, code); got " + args.size() + " args");
            }
        }
        final Matcher catches = CATCH.matcher(src);
        while (catches.find()) {
            final String v = catches.group(1);
            if (Pattern.compile("\\b" + v + "\\s*\\.\\s*toString\\s*\\(").matcher(src).find()
                    || Pattern.compile("\\+\\s*" + v + "\\b").matcher(src).find()
                    || Pattern.compile("\\b" + v + "\\s*\\+").matcher(src).find()
                    || Pattern.compile("String\\s*\\.\\s*valueOf\\s*\\(\\s*" + v + "\\b").matcher(src).find()) {
                bad.add("caught exception '" + v + "' stringified");
            }
            // Any Diag call mentioning the caught exception may only pass its CLASS.
            final Matcher diag = Pattern.compile("Diag\\s*\\.\\s*\\w+\\s*\\(([^;]*);").matcher(src);
            while (diag.find()) {
                final String args = diag.group(1).replaceAll("\\b" + v + "\\s*\\.\\s*getClass\\s*\\(\\s*\\)", "");
                if (Pattern.compile("\\b" + v + "\\b").matcher(args).find()) {
                    bad.add("Diag call includes caught exception '" + v + "' other than its class");
                }
            }
        }
        return bad;
    }

    /** Top-level comma-separated arguments of the call whose '(' ended at {@code from}. */
    static List<String> splitArgs(final String src, final int from) {
        final List<String> args = new ArrayList<>();
        int depth = 1;
        final StringBuilder cur = new StringBuilder();
        for (int i = from; i < src.length() && depth > 0; i++) {
            final char c = src.charAt(i);
            if (c == '(' || c == '[' || c == '{') {
                depth++;
            } else if (c == ')' || c == ']' || c == '}') {
                depth--;
                if (depth == 0) {
                    break;
                }
            }
            if (c == ',' && depth == 1) {
                args.add(cur.toString());
                cur.setLength(0);
            } else {
                cur.append(c);
            }
        }
        if (cur.toString().trim().length() > 0 || !args.isEmpty()) {
            args.add(cur.toString());
        }
        return args;
    }

    @Test
    public void shippedSourcesAreClean() {
        final File root = new File(TestSupport.pluginAndroidDir(), "src/main/java");
        final List<File> files = new ArrayList<>();
        collect(root, files);
        assertTrue("expected sources under " + root, files.size() >= 10);
        boolean sawDiag = false;
        for (final File f : files) {
            sawDiag |= f.getName().equals("Diag.java");
            assertEquals(f.getName(), new ArrayList<String>(), scan(f.getName(), TestSupport.read(f)));
        }
        assertTrue(sawDiag);
    }

    @Test
    public void theScannerCatchesEachForbiddenPattern() {
        final String[] bad = {
                "class A { void f() { try { x(); } catch (Exception e) { String s = e.getMessage(); } } }",
                "class A { void f() { try { x(); } catch (Exception e) { String s = e.getLocalizedMessage(); } } }",
                "class A { void f() { try { x(); } catch (Exception e) { e.printStackTrace(); } } }",
                "class A { void f() { try { x(); } catch (Throwable t) { Log.w(\"T\", \"x\", t); } } }",
                "class A { void f() { try { x(); } catch (Throwable t) { String s = \"x\" + t; } } }",
                "class A { void f() { try { x(); } catch (Throwable t) { String s = t.toString(); } } }",
                "class A { void f() { try { x(); } catch (Throwable t) { String s = String.valueOf(t); } } }",
                "class A { void f() { try { x(); } catch (Throwable t) { Diag.failure(\"op\", t); } } }",
                "class A { void f() { try { x(); } catch (final Throwable t) { Diag.failure(\"op\" + t.getCause(), t.getClass()); } } }",
                "class A { void f(PluginCall c, String m) { c.reject(m, \"code\"); } }",
                "class A { void f() { System.out.println(1); } }",
                "class A { void f(Exception ex) { Logger.error(\"T\", \"m\", ex); } }",
                "class A { void f(Exception ex) { com.getcapacitor.Logger.error(\"m\"); } }",
                "class A { void f(PluginCall c, Exception ex) { c.reject(null, \"code\", ex); } }",
                "class A { void f(PluginCall c) { c.reject(\"code\"); } }",
                "class A { void f(PluginCall c, Exception ex) { c.reject(\"m\", ex); } }",
        };
        for (final String source : bad) {
            assertTrue(source, !scan("A.java", source).isEmpty());
        }
        final String good = "class A { void f(PluginCall c) { try { x(); } catch (final Throwable t) { Diag.failure(\"op\", t.getClass()); } c.reject(null, Outcome.code(op, r)); } }";
        assertEquals(new ArrayList<String>(), scan("A.java", good));
        // Mentions in comments and string literals are not code.
        assertEquals(new ArrayList<String>(), scan("A.java", "class A { /* e.getMessage() */ String s = \"Log.w(e)\"; // printStackTrace()\n }"));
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
