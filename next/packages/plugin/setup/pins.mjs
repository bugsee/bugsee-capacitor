// The versions `bugsee-capacitor setup` writes into a project. tests/pins.test.ts compares GRADLE_PLUGIN_VERSION with next/versions.json.
export const GRADLE_PLUGIN_VERSION = '4.1.2';
// The Bugsee Gradle plugin needs the Kotlin Gradle plugin on the classpath, also in a Java-only app; any release that works with the app's AGP will do.
// A Kotlin Gradle plugin the project already declares is kept and this one is not added.
export const KOTLIN_VERSION = '2.2.20';
// What the Bugsee Gradle plugin needs (docs/android-gradle-plugin.md): an older project fails the build at once with a readable message.
export const MIN_AGP = [8, 6, 0];
export const MIN_GRADLE = [8, 7, 0];
