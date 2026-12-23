#!/usr/bin/env bash
# CI helper: per-user Gradle settings that make dependency resolution ride out Maven Central 429s and slow responses:
# longer HTTP timeouts and more, backed-off repository retries (the defaults are short timeouts and few attempts).
# Written to the runner's ~/.gradle/gradle.properties, so they apply to the harness and to the generated Playground project alike.
set -euo pipefail
mkdir -p "$HOME/.gradle"
cat >> "$HOME/.gradle/gradle.properties" <<'PROPS'
systemProp.org.gradle.internal.http.connectionTimeout=60000
systemProp.org.gradle.internal.http.socketTimeout=60000
systemProp.org.gradle.internal.repository.max.retries=6
systemProp.org.gradle.internal.repository.initial.backoff=2000
PROPS
