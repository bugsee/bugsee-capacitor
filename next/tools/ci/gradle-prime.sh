#!/usr/bin/env bash
# CI helper: obtain the Gradle wrapper distribution with a bounded retry (run from the directory that holds ./gradlew).
# The download from services.gradle.org is the one step that sometimes answers 403 or times out on hosted runners; a verified
# distribution is then cached under ~/.gradle/wrapper. It only fetches the distribution: no build or test is run or retried here.
set -euo pipefail
for attempt in 1 2 3; do
  if ./gradlew --no-daemon --version >/dev/null; then exit 0; fi
  echo "gradle distribution download attempt $attempt failed"; sleep $((attempt * 20))
done
echo "could not obtain the Gradle distribution"
exit 1
