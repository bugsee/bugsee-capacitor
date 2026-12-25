#!/usr/bin/env bash
set -euo pipefail

if [[ "${1:-}" == "" ]]; then
  echo "Usage: ./scripts/release.sh <version>"
  exit 1
fi


# 0. The vendored option manifests must equal the published ones (a failed download fails the release; nothing is tagged)
# The check reads the working tree, the release commits the index: both must be exactly the committed pins and fixtures (untracked files count).
if [[ -n "$(git status --porcelain --untracked-files=all -- ':/tools/options/fixtures' ':/versions.json')" ]]; then
  echo "Uncommitted changes to the option manifests or the pins: commit them first"
  exit 1
fi
# The manifests must come from the published endpoint, never from a mirror set in the environment.
unset BUGSEE_OPTIONS_MANIFEST_BASE
node "$(dirname "$0")/../tools/options/refresh-fixtures.mjs" --check


# 1. Release publishing is not set up yet (issue #20): the version bump, the tag and the publish arrive with it.
echo "Release publishing is not set up yet (issue #20): the manifests check passed, nothing was changed or tagged."
exit 1
