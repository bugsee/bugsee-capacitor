#!/usr/bin/env bash

source ./version.txt

cd ./dist

if [ ${RELEASE-false} == true ]
then
    # PROD: publish built artifacts to the NPM registry
    if [[ $BUGSEE_PLUGIN_VERSION == *beta* ]]; then
        npm publish --tag beta
    else
        npm publish
    fi
else
    # DEV: make dry run to check whether everything is correct
    npm publish --dry-run
fi

cd -