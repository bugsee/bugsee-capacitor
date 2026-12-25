package com.bugsee.capacitor.gradle;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Map;
import java.util.stream.Stream;
import org.gradle.testkit.runner.BuildResult;
import org.gradle.testkit.runner.GradleRunner;
import org.gradle.testkit.runner.TaskOutcome;
import org.junit.After;
import org.junit.AfterClass;
import org.junit.BeforeClass;
import org.junit.Test;

/**
 * The conditions under which the library's Gradle script records the build-token fingerprint (docs/build-token-check.md), run for real.
 * One throwaway project is shared by the tests of this class: the library under test is a copy of android/build.gradle (so the checked-in
 * script is what runs, and nothing is written into the source tree), beside an empty stand-in for the Capacitor Android module and an app
 * project that applies a stand-in for the Bugsee Gradle plugin when the build is given -PapplyBugseePlugin. Only the plugin ID matters to
 * the script, and the stand-in registers it with a harmless implementation class that Gradle ships (BasePlugin). The app project of the
 * fixture must therefore apply nothing that applies BasePlugin first, such as the Android Gradle plugin. The build without
 * -PapplyBugseePlugin is the control that shows the ID is not registered by anything else.
 */
public class TokenFingerprintTest {
    private static final String TOKEN = "BGSAPT:11111111-2222-3333-4444-555555555555";
    private static final String OTHER = "BGSAPT:99999999-8888-7777-6666-555555555555";
    private static final String PLACEHOLDER = "00000000-0000-4000-8000-000000000000";
    private static final String ASSET = "bugsee_build_token_fingerprint.txt";
    private static final String TASK = ":bugsee-plugin:writeReleaseBugseeTokenFingerprint";

    private static Path project;

    @BeforeClass
    public static void createProject() throws IOException {
        String pluginDir = required("bugsee.pluginAndroidDir");
        project = Files.createTempDirectory("bugsee-fingerprint-");
        write("settings.gradle",
            "pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }\n"
                + "rootProject.name = 'fingerprint-fixture'\n"
                + "include ':capacitor-android', ':bugsee-plugin', ':app'\n");
        write("build.gradle",
            "buildscript {\n"
                + "    repositories { google(); mavenCentral() }\n"
                + "    dependencies {\n"
                + "        classpath 'com.android.tools.build:gradle:8.2.1'\n"
                + "        classpath files('stub-plugin')\n"
                + "    }\n"
                + "}\n"
                + "allprojects { repositories { google(); mavenCentral() } }\n");
        write("stub-plugin/META-INF/gradle-plugins/com.bugsee.android.gradle.properties",
            "implementation-class=org.gradle.api.plugins.BasePlugin\n");
        write("capacitor-android/build.gradle",
            "apply plugin: 'com.android.library'\nandroid { namespace 'fixture.capacitor'; compileSdk 34 }\n");
        write("app/build.gradle", "if (project.hasProperty('applyBugseePlugin')) apply plugin: 'com.bugsee.android.gradle'\n");
        Files.createDirectories(project.resolve("bugsee-plugin/src/main"));
        write("bugsee-plugin/src/main/AndroidManifest.xml", "<manifest/>\n");
        Files.copy(Path.of(pluginDir, "build.gradle"), project.resolve("bugsee-plugin/build.gradle"));
        write("gradle.properties", "org.gradle.jvmargs=-Xmx1536m\nandroid.useAndroidX=true\n");
        write("local.properties", Files.readString(Path.of(required("bugsee.localProperties"))));
    }

    @AfterClass
    public static void deleteProject() throws IOException {
        if (project == null) return;
        try (Stream<Path> files = Files.walk(project)) {
            files.sorted((a, b) -> b.compareTo(a)).forEach(p -> p.toFile().delete());
        }
    }

    @After
    public void removeProperties() throws IOException {
        Files.deleteIfExists(project.resolve("bugsee.properties"));
    }

    @Test
    public void recordsTheFingerprintOfTheTokenInBugseePropertiesWhenThePluginIsApplied() throws IOException {
        properties("app_token=" + TOKEN);
        assertEquals(fingerprint(TOKEN), run(true, env()));
    }

    @Test
    public void theFingerprintIsOneWayAndTheTokenIsNowhereInTheLibraryBuildFolderOrTheConsole() throws IOException {
        properties("app_token=" + TOKEN);
        BuildResult result = build(true, env(), TASK);
        String fp = read();
        assertNotNull("nothing was recorded", fp);
        assertTrue(fp.matches("[0-9a-f]{16}"));
        assertFalse(result.getOutput().contains(TOKEN));
        try (Stream<Path> files = Files.walk(project.resolve("bugsee-plugin/build"))) {
            for (Path p : (Iterable<Path>) files.filter(Files::isRegularFile)::iterator) {
                // Every file the build left, read byte for byte as ISO-8859-1.
                assertFalse(p.toString(), Files.readString(p, StandardCharsets.ISO_8859_1).contains(TOKEN));
            }
        }
    }

    @Test
    public void trimsTheTokenLikeThePluginDoes() throws IOException {
        properties("app_token=   " + TOKEN + " \t  ");
        assertEquals(fingerprint(TOKEN), run(true, env()));
    }

    @Test
    public void recordsNothingWhenTheBuildDoesNotApplyTheBugseePlugin() throws IOException {
        properties("app_token=" + TOKEN);
        assertNull(run(false, env()));
    }

    @Test
    public void recordsNothingWithoutBugseeProperties() {
        assertNull(run(true, env()));
    }

    @Test
    public void recordsNothingWhenThereIsNoAppToken() throws IOException {
        properties("app_token=\nendpoint=https://example.invalid\n");
        assertNull(run(true, env()));
    }

    @Test
    public void recordsNothingFromAFileThePluginCouldNotReadEither() throws IOException {
        // java.util.Properties refuses a malformed unicode escape; the script then records nothing instead of failing the build.
        properties("app_token=" + TOKEN + "\n" + "broken=\\u12\n");
        assertNull(run(true, env()));
    }

    @Test
    public void recordsNothingWhenAPerVariantTokenExists() throws IOException {
        properties("app_token=" + TOKEN + "\nvariant.staging.app_token=" + OTHER + "\n");
        assertNull(run(true, env()));
    }

    @Test
    public void anEmptyPerVariantTokenIsNotOne() throws IOException {
        properties("app_token=" + TOKEN + "\nvariant.staging.app_token=\nvariant.beta.app_token=   \n");
        assertEquals(fingerprint(TOKEN), run(true, env()));
    }

    @Test
    public void thePlaceholderTokenCountsAsNoToken() throws IOException {
        properties("app_token=" + PLACEHOLDER);
        assertNull(run(true, env()));
        properties("app_token=  " + PLACEHOLDER + "  ");
        assertNull(run(true, env()));
    }

    @Test
    public void aPlaceholderInThePerVariantKeysIsNotAPerVariantToken() throws IOException {
        properties("app_token=" + TOKEN + "\nvariant.staging.app_token=" + PLACEHOLDER + "\n");
        assertEquals(fingerprint(TOKEN), run(true, env()));
    }

    @Test
    public void aPlaceholderEnvironmentTokenDoesNotSuppressTheFilesToken() throws IOException {
        properties("app_token=" + TOKEN);
        assertEquals(fingerprint(TOKEN), run(true, env("BUGSEE_APP_TOKEN", PLACEHOLDER)));
    }

    @Test
    public void aRealTokenThatMerelyLooksLikeThePlaceholderIsStillRecorded() throws IOException {
        String near = "00000000-0000-4000-8000-000000000001";
        properties("app_token=" + near);
        assertEquals(fingerprint(near), run(true, env()));
    }

    @Test
    public void recordsNothingWhenTheEnvironmentTokenDiffers() throws IOException {
        properties("app_token=" + TOKEN);
        assertNull(run(true, env("BUGSEE_APP_TOKEN", OTHER)));
    }

    @Test
    public void recordsWhenTheEnvironmentTokenIsTheSameOrBlank() throws IOException {
        properties("app_token=" + TOKEN);
        assertEquals(fingerprint(TOKEN), run(true, env("BUGSEE_APP_TOKEN", " " + TOKEN + " ")));
        assertEquals(fingerprint(TOKEN), run(true, env("BUGSEE_APP_TOKEN", "   ")));
    }

    @Test
    public void theEnvironmentTokenAloneIsNeverUsed() {
        assertNull(run(true, env("BUGSEE_APP_TOKEN", TOKEN)));
    }

    @Test
    public void bugseeNoTokenCheckSwitchesItOffWhateverItsValue() throws IOException {
        properties("app_token=" + TOKEN);
        assertNull(run(true, env("BUGSEE_NO_TOKEN_CHECK", "1")));
        assertNull(run(true, env("BUGSEE_NO_TOKEN_CHECK", "")));
    }

    @Test
    public void aTokenThatGoesAwayTakesItsFingerprintOutOfTheNextBuild() throws IOException {
        properties("app_token=" + TOKEN);
        assertEquals(fingerprint(TOKEN), run(true, env()));
        properties("app_token=" + OTHER);
        assertEquals(fingerprint(OTHER), run(true, env()));
        Files.delete(project.resolve("bugsee.properties"));
        assertNull(run(true, env()));
    }

    @Test
    public void theAssetReachesThePackagedLibraryAssets() throws IOException {
        properties("app_token=" + TOKEN);
        build(true, env(), ":bugsee-plugin:packageReleaseAssets");
        try (Stream<Path> files = Files.walk(project.resolve("bugsee-plugin/build/intermediates"))) {
            Path merged = files.filter(p -> p.getFileName().toString().equals(ASSET) && p.toString().contains("/library_assets/release")).findFirst().orElse(null);
            assertNotNull("the asset is not in the library assets that go into the AAR", merged);
            assertEquals(fingerprint(TOKEN), Files.readString(merged).trim());
        }
    }

    @Test
    public void theTestVectorMatchesTheFacadeTest() {
        // The value tests/build-token-check.test.ts expects of the facade for this token (sha256, first 16 hex characters), so both sides are tied to one value.
        assertEquals("4272d53bbf664c49", fingerprint(TOKEN));
    }

    @Test
    public void onlyReleaseVariantsGetTheTask() throws IOException {
        String tasks = build(true, env(), ":bugsee-plugin:tasks", "--all").getOutput();
        assertTrue(tasks.contains("writeReleaseBugseeTokenFingerprint"));
        assertFalse(tasks.contains("writeDebugBugseeTokenFingerprint"));
    }

    // ---- helpers ----

    private static String required(String name) {
        String value = System.getProperty(name);
        assertNotNull("system property " + name + " is not set", value);
        return value;
    }

    private static void write(String path, String text) throws IOException {
        Path file = project.resolve(path);
        Files.createDirectories(file.getParent());
        Files.writeString(file, text, StandardCharsets.UTF_8);
    }

    private static void properties(String text) throws IOException {
        write("bugsee.properties", text);
    }

    private static Map<String, String> env(String... pairs) {
        Map<String, String> env = new HashMap<>(System.getenv());
        env.keySet().removeIf(k -> k.startsWith("BUGSEE_"));
        for (int i = 0; i < pairs.length; i += 2) env.put(pairs[i], pairs[i + 1]);
        return env;
    }

    private static BuildResult build(boolean applyPlugin, Map<String, String> env, String... args) {
        java.util.List<String> all = new java.util.ArrayList<>(java.util.List.of(args));
        all.add("--stacktrace");
        // A user-level `org.gradle.configureondemand=true` would leave the app project unconfigured and hide the stand-in plugin.
        all.add("--no-configure-on-demand");
        if (applyPlugin) all.add("-PapplyBugseePlugin");
        return GradleRunner.create()
            .withProjectDir(project.toFile())
            // The Gradle home of the build itself: its downloads are cached (the CI runner caches it) and it carries the network settings of tools/ci/gradle-network.sh. Settings and init scripts of the user's Gradle home apply to these builds too.
            .withTestKitDir(new File(required("bugsee.gradleUserHome")))
            .withEnvironment(env)
            .withArguments(all)
            .forwardOutput()
            .build();
    }

    /** Runs the task; the recorded fingerprint, or null when the build recorded nothing. */
    private static String run(boolean applyPlugin, Map<String, String> env) {
        BuildResult result = build(applyPlugin, env, TASK);
        assertNotNull("the task is not in the build", result.task(TASK));
        TaskOutcome outcome = result.task(TASK).getOutcome();
        assertTrue("task outcome " + outcome, outcome == TaskOutcome.SUCCESS || outcome == TaskOutcome.UP_TO_DATE);
        try {
            return read();
        } catch (IOException e) {
            throw new AssertionError(e);
        }
    }

    private static String read() throws IOException {
        try (Stream<Path> files = Files.walk(project.resolve("bugsee-plugin/build"))) {
            File[] found = files.filter(p -> p.getFileName().toString().equals(ASSET) && p.toString().contains("/build/generated/")).map(Path::toFile).toArray(File[]::new);
            assertTrue("more than one asset: " + found.length, found.length <= 1);
            return found.length == 0 ? null : Files.readString(found[0].toPath()).trim();
        }
    }

    private static String fingerprint(String token) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder();
            for (int i = 0; i < 8; i++) hex.append(String.format("%02x", digest[i] & 0xff));
            return hex.toString();
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new AssertionError(e);
        }
    }
}
