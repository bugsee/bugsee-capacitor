#!/usr/bin/env bash

# tools info
if [[ "$NVM_DIR" != "" && "$NODE_VERSION" != "" ]]; then
    [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"  # This loads nvm
    nvm use $NODE_VERSION
    npm --version
    node --version
fi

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