#!/usr/bin/env bash
# One-time local setup for the Gradle harness. Treats the Capacitor copy as untrusted data:
# it is only copied, never modified, and never executed except as a Gradle library module.
#
#   CAP_ANDROID_SRC   directory holding the `capacitor` module of @capacitor/android 6.2.4
#   ANDROID_SDK_ROOT  Android SDK (default ~/Library/Android/sdk)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
src="${CAP_ANDROID_SRC:?set CAP_ANDROID_SRC to .../node_modules/@capacitor/android/capacitor}"
rm -rf "$here/.cap" && mkdir -p "$here/.cap"
cp -R "$src" "$here/.cap/capacitor"
# The package.json of the package that holds the module (its folder above): the Gradle script records the Capacitor version from it.
if [ -f "$src/../package.json" ]; then cp "$src/../package.json" "$here/.cap/package.json"; fi
# local.properties is a Java properties file: a backslash must be doubled (Windows-style SDK paths).
sdk_dir="${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}"
printf 'sdk.dir=%s\n' "${sdk_dir//\\/\\\\}" > "$here/local.properties"
echo "harness ready. Run: JAVA_HOME=\$(/usr/libexec/java_home -v 17) ./gradlew test :app:processDebugMainManifest"
