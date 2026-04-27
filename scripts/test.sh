#!/usr/bin/env bash
set -euo pipefail

# Capacitor V6 plugin verification entry point.
# For full native integration testing, install the packed tarball
# (npm pack + npm install ./bugsee-capacitor-*.tgz) into a Capacitor
# host app and run cap sync + Xcode/Android Studio build.
echo "Running web build verification..."
npm run -s verify:web
echo
echo "Web verify ok. Native verification:"
echo "  npm run verify:ios       # requires CocoaPods + Xcode"
echo "  npm run verify:android   # requires Android SDK + Gradle"
