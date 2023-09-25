#!/usr/bin/env bash


# --------------------------------
echo "Initializing..."
# --------------------------------

WORKSPACE=${WORKSPACE-$PWD}
export PATH=$PATH:/usr/local/bin:${WORKSPACE}/node_modules/.bin
source ${WORKSPACE}/version.txt
BUGSEE_PLUGIN_BUILD=$(git rev-parse --short HEAD)
SCRIPTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}" )" >/dev/null 2>&1 && pwd )"
PROJECT_DIR=$(dirname "${SCRIPTS_DIR}")
GIT_RESET=false
FORCE_INSTALL=false

while getopts "cia" flag
do
    case "${flag}" in
        c) GIT_RESET=true;;
        i) FORCE_INSTALL=true;;
    esac
done


# --------------------------------
echo "Cleaning target directory..."
# --------------------------------

rm -rf ${WORKSPACE}/dist

if [[ "$GIT_RESET" == true ]]; then
    # clean all
    git reset --hard HEAD
    git clean -fdx
fi

mkdir -p ${WORKSPACE}/dist
mkdir -p ${WORKSPACE}/dist/src/ios
mkdir -p ${WORKSPACE}/dist/src/android
mkdir -p ${WORKSPACE}/dist/www


# --------------------------------
echo "Copying assets..."
# --------------------------------

cp ${WORKSPACE}/src/plugin/src/android/* ${WORKSPACE}/dist/src/android/
cp ${WORKSPACE}/src/plugin/src/ios/* ${WORKSPACE}/dist/src/ios/
cp ${WORKSPACE}/src/plugin/templates/* ${WORKSPACE}/dist/


# --------------------------------
echo "Injecting versions..."
# --------------------------------

cat > ${WORKSPACE}/dist/src/ios/BugseePluginVersion.h <<INJ
#define BUGSEE_PLUGIN_VERSION  @"${BUGSEE_PLUGIN_VERSION}"
#define BUGSEE_PLUGIN_BUILD @"${BUGSEE_PLUGIN_BUILD}-${BUILD_NUMBER}"
INJ

cat > ${WORKSPACE}/dist/src/android/BugseePluginVersion.java <<INJ2
package com.bugsee.cordova;

public class BugseePluginVersion {
	public static String VERSION = "${BUGSEE_PLUGIN_VERSION}";
	public static String BUILD = "${BUGSEE_PLUGIN_BUILD}-${BUILD_NUMBER}";
}
INJ2

sed -e "s/IOS_VERSION/${IOS_VERSION}/g" -e "s/ANDROID_VERSION/${ANDROID_VERSION}/g" -e "s/BUGSEE_PLUGIN_VERSION/${BUGSEE_PLUGIN_VERSION}/g" "${WORKSPACE}/src/plugin/templates/plugin.xml" > "${WORKSPACE}/dist/plugin.xml"
sed -e "s/BUGSEE_PLUGIN_VERSION/${BUGSEE_PLUGIN_VERSION}/g" "${WORKSPACE}/src/plugin/templates/package.json" > "${WORKSPACE}/dist/package.json"
sed -e "s/IOS_VERSION/${IOS_VERSION}/g" -e "s/ANDROID_VERSION/${ANDROID_VERSION}/g" "${WORKSPACE}/src/plugin/templates/README.md" > "${WORKSPACE}/dist/README.md"


# --------------------------------
echo "Building..."
# --------------------------------

if [[ "$FORCE_INSTALL" == true ]]; then
    npm install
fi

npm run -s build


# --------------------------------
echo "Patching..."
# --------------------------------

if [[ "$OSTYPE" == "darwin"* ]]; then
    sed -E -i '' "s/@@VERSION/${BUGSEE_PLUGIN_VERSION}/" ./dist/www/bugsee.js
    sed -E -i '' "s/@@BUILD/${BUGSEE_PLUGIN_BUILD}/" ./dist/www/bugsee.js
else
    sed -e "s/@@VERSION/${BUGSEE_PLUGIN_VERSION}/" -i ./dist/www/bugsee.js
    sed -e "s/@@BUILD/${BUGSEE_PLUGIN_BUILD}/" -i ./dist/www/bugsee.js
fi


# --------------------------------
echo "Build completed."
# --------------------------------