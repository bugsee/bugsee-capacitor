#!/usr/bin/env bash
set -euo pipefail

CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD)"

if [[ "${1:-}" == "" ]]; then
  echo "Usage: ./scripts/release.sh <version>"
  exit 1
fi

NEW_VERSION="$1"


# 0. The vendored option manifests must equal the published ones (a failed download fails the release; nothing is tagged)
# The check reads the working tree, the release commits the index: both must be exactly the committed pins and fixtures (untracked files count).
if [[ -n "$(git status --porcelain --untracked-files=all -- ':/next/tools/options/fixtures' ':/next/versions.json')" ]]; then
  echo "Uncommitted changes to the option manifests or the pins: commit them first"
  exit 1
fi
# The manifests must come from the published endpoint, never from a mirror set in the environment.
unset BUGSEE_OPTIONS_MANIFEST_BASE
node "$(dirname "$0")/../next/tools/options/refresh-fixtures.mjs" --check


# 1. Update version.txt
if [[ "$OSTYPE" == "darwin"* ]]; then
    sed -E -i '' "s/BUGSEE_PLUGIN_VERSION=\"[^\"]+\"/BUGSEE_PLUGIN_VERSION=\"${NEW_VERSION}\"/" ./version.txt
else
    sed -E -i "s/BUGSEE_PLUGIN_VERSION=\"[^\"]+\"/BUGSEE_PLUGIN_VERSION=\"${NEW_VERSION}\"/" ./version.txt
fi

# shellcheck disable=SC1091
source ./version.txt

if [[ "${NEW_VERSION}" != "${BUGSEE_PLUGIN_VERSION}" ]]; then
  echo "Failed to update version file"
  exit 1
fi


# 2. Sync into package.json (npm publish reads version from here)
node -e "
const fs = require('fs');
const p = require('./package.json');
p.version = '${NEW_VERSION}';
fs.writeFileSync('./package.json', JSON.stringify(p, null, 2) + '\n');
"


# 3. Create release commit + tag
git add ./version.txt ./package.json
git commit -m "Release: Bump version to ${NEW_VERSION}"
git push origin "HEAD:refs/for/${CURRENT_BRANCH}"

git tag "v${NEW_VERSION}"
git push origin "v${NEW_VERSION}"
