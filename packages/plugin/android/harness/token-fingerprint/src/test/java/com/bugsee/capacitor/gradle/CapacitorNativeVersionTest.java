package com.bugsee.capacitor.gradle;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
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
 * The Capacitor runtime version that the library's Gradle script records as an asset of every variant (contract A12, wrapper context key
 * {@code capacitor-native}), run for real. The throwaway project lays out a Capacitor host the way {@code cap sync} does: the
 * {@code :capacitor-android} project lives in {@code node_modules/@capacitor/android/capacitor}, and the package it belongs to (the folder
 * above) has the package.json that carries the version.
 */
public class CapacitorNativeVersionTest {
    private static final String ASSET = "bugsee_capacitor_native_version.txt";
    private static final String DEBUG = ":bugsee-plugin:writeDebugBugseeCapacitorNativeVersion";
    private static final String RELEASE = ":bugsee-plugin:writeReleaseBugseeCapacitorNativeVersion";

    private static Path project;

    @BeforeClass
    public static void createProject() throws IOException {
        String pluginDir = required("bugsee.pluginAndroidDir");
        project = Files.createTempDirectory("bugsee-capver-");
        write("settings.gradle",
            "pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }\n"
                + "rootProject.name = 'capver-fixture'\n"
                + "include ':capacitor-android', ':bugsee-plugin'\n"
                + "project(':capacitor-android').projectDir = new File(settingsDir, 'node_modules/@capacitor/android/capacitor')\n");
        write("build.gradle",
            "buildscript {\n"
                + "    repositories { google(); mavenCentral() }\n"
                + "    dependencies { classpath 'com.android.tools.build:gradle:8.2.1' }\n"
                + "}\n"
                + "allprojects { repositories { google(); mavenCentral() } }\n");
        write("node_modules/@capacitor/android/capacitor/build.gradle",
            "apply plugin: 'com.android.library'\nandroid { namespace 'fixture.capacitor'; compileSdk 34 }\n");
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
    public void removePackage() throws IOException {
        Files.deleteIfExists(manifest());
    }

    @Test
    public void recordsTheVersionOfTheInstalledCapacitorAndroidPackageForDebugAndRelease() throws IOException {
        pkg("{\"name\":\"@capacitor/android\",\"name\":\"@capacitor/android\",\"version\":\"8.7.1\",\"dependencies\":{}}");
        assertEquals("8.7.1", run(DEBUG));
        assertEquals("8.7.1", run(RELEASE));
    }

    @Test
    public void followsAnUpgradeOnTheNextBuildAndKeepsAPrereleaseTag() throws IOException {
        pkg("{\"name\":\"@capacitor/android\",\"version\":\"6.2.4\"}");
        assertEquals("6.2.4", run(DEBUG));
        pkg("{\"name\":\"@capacitor/android\",\"version\":\"8.0.0-rc.1\"}");
        assertEquals("8.0.0-rc.1", run(DEBUG));
        pkg("{\"name\":\"@capacitor/android\",\"version\":\" 7.4.0 \"}");
        assertEquals("7.4.0", run(DEBUG));
    }

    @Test
    public void recordsNothingWhenThePackageIsMissingOrUnreadable() throws IOException {
        pkg("{\"name\":\"@capacitor/android\",\"version\":\"8.7.1\"}");
        assertEquals("8.7.1", run(DEBUG));
        Files.delete(manifest());
        assertNull(run(DEBUG));
        pkg("this is not json");
        assertNull(run(DEBUG));
        pkg("");
        assertNull(run(DEBUG));
    }

    @Test
    public void recordsNothingFromAPackageThatIsNotCapacitorAndroid() throws IOException {
        // A host that maps :capacitor-android to a copy: the folder above may hold the app's own package.json.
        pkg("{\"name\":\"my-app\",\"version\":\"1.2.3\"}");
        assertNull(run(DEBUG));
        pkg("{\"version\":\"1.2.3\"}");
        assertNull(run(DEBUG));
        pkg("{\"name\":\"@capacitor/ios\",\"version\":\"1.2.3\"}");
        assertNull(run(DEBUG));
    }

    @Test
    public void recordsNothingForAVersionThatIsNotSemverShaped() throws IOException {
        for (String bad : new String[] {"\"latest\"", "\"8.7\"", "\"v8.7.1\"", "\"8.7.1 beta\"", "\"8.7.1-\"", "\"8.7.1+\"", "8", "null", "[\"8.7.1\"]", "{}", "\"8.7.1\\n9.0.0\"", "\"1.2.3-" + "a".repeat(80) + "\""}) {
            pkg("{\"name\":\"@capacitor/android\",\"version\":" + bad + "}");
            assertNull(bad, run(DEBUG));
        }
        pkg("[\"8.7.1\"]");
        assertNull(run(DEBUG));
        pkg("{\"name\":\"x\"}");
        assertNull(run(DEBUG));
    }

    @Test
    public void anUpgradeIsSeenByTheNextBuildWithTheConfigurationCacheOn() throws IOException {
        // A file read the build cannot see would leave the old version in a reused configuration cache.
        pkg("{\"name\":\"@capacitor/android\",\"version\":\"6.2.4\"}");
        build(DEBUG, "--configuration-cache");
        assertEquals("6.2.4", recorded(DEBUG));
        BuildResult again = build(DEBUG, "--configuration-cache");
        assertTrue(again.getOutput(), again.getOutput().contains("Reusing configuration cache"));
        assertEquals("6.2.4", recorded(DEBUG));
        pkg("{\"name\":\"@capacitor/android\",\"version\":\"8.7.1\"}");
        build(DEBUG, "--configuration-cache");
        assertEquals("8.7.1", recorded(DEBUG));
        Files.delete(manifest());
        build(DEBUG, "--configuration-cache");
        assertNull(recorded(DEBUG));
    }

    @Test
    public void theAssetReachesThePackagedLibraryAssetsOfEveryVariant() throws IOException {
        pkg("{\"name\":\"@capacitor/android\",\"version\":\"8.7.1\"}");
        for (String variant : new String[] {"Debug", "Release"}) {
            build(":bugsee-plugin:package" + variant + "Assets");
            try (Stream<Path> files = Files.walk(project.resolve("bugsee-plugin/build/intermediates"))) {
                Path merged = files.filter(p -> p.getFileName().toString().equals(ASSET) && p.toString().contains("/library_assets/" + variant.toLowerCase())).findFirst().orElse(null);
                assertNotNull("the asset is not in the " + variant + " library assets that go into the AAR", merged);
                assertEquals("8.7.1", Files.readString(merged).trim());
            }
        }
    }

    @Test
    public void aSymlinkedPackageIsFollowedLikeANpmWorkspaceOrPnpmInstall() throws IOException {
        // The host's node_modules/@capacitor/android is a link to the real package (pnpm, npm link, a workspace).
        Path real = Files.createTempDirectory("bugsee-capver-real-");
        try {
            Files.writeString(real.resolve("package.json"), "{\"name\":\"@capacitor/android\",\"version\":\"7.6.11\"}", StandardCharsets.UTF_8);
            Path link = project.resolve("node_modules/@capacitor/android");
            Path moved = project.resolve("node_modules/@capacitor/android-real");
            Files.move(link, moved);
            Files.move(moved.resolve("capacitor"), real.resolve("capacitor"));
            Files.createSymbolicLink(link, real);
            try {
                assertEquals("7.6.11", run(DEBUG));
            } finally {
                Files.delete(link);
                Files.createDirectories(moved);
                Files.move(real.resolve("capacitor"), moved.resolve("capacitor"));
                Files.move(moved, link);
            }
        } finally {
            try (Stream<Path> files = Files.walk(real)) {
                files.sorted((a, b) -> b.compareTo(a)).forEach(p -> p.toFile().delete());
            }
        }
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

    private static Path manifest() {
        return project.resolve("node_modules/@capacitor/android/package.json");
    }

    private static void pkg(String json) throws IOException {
        write("node_modules/@capacitor/android/package.json", json);
    }

    private static BuildResult build(String... args) {
        java.util.List<String> all = new java.util.ArrayList<>(java.util.List.of(args));
        all.add("--stacktrace");
        all.add("--no-configure-on-demand");
        Map<String, String> env = new HashMap<>(System.getenv());
        env.keySet().removeIf(k -> k.startsWith("BUGSEE_"));
        return GradleRunner.create()
            .withProjectDir(project.toFile())
            .withTestKitDir(new File(required("bugsee.gradleUserHome")))
            .withEnvironment(env)
            .withArguments(all)
            .forwardOutput()
            .build();
    }

    /** Runs the task; the recorded version, or null when the build recorded nothing. */
    private static String run(String task) {
        BuildResult result = build(task);
        assertNotNull("the task is not in the build", result.task(task));
        TaskOutcome outcome = result.task(task).getOutcome();
        assertTrue("task outcome " + outcome, outcome == TaskOutcome.SUCCESS || outcome == TaskOutcome.UP_TO_DATE);
        return recorded(task);
    }

    /** The asset the task last wrote, or null when it wrote none. */
    private static String recorded(String task) {
        try (Stream<Path> files = Files.walk(project.resolve("bugsee-plugin/build"))) {
            String variant = task.contains("writeDebug") ? "Debug" : "Release";
            File[] found = files.filter(p -> p.getFileName().toString().equals(ASSET) && p.toString().contains("/build/generated/") && p.toString().contains("/write" + variant + "BugseeCapacitorNativeVersion/")).map(Path::toFile).toArray(File[]::new);
            assertTrue("more than one asset: " + found.length, found.length <= 1);
            return found.length == 0 ? null : Files.readString(found[0].toPath()).trim();
        } catch (IOException e) {
            throw new AssertionError(e);
        }
    }
}
