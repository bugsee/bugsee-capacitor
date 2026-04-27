#!/usr/bin/env bash
set -euo pipefail

# shellcheck disable=SC1091
source ./version.txt

if [[ "${RELEASE:-false}" == "true" ]]; then
    # PROD: publish to npm
    if [[ "$BUGSEE_PLUGIN_VERSION" == *beta* ]]; then
        npm publish --tag beta
    else
        npm publish
    fi
else
    # DEV: dry-run to validate the package contents
    npm publish --dry-run
fi
