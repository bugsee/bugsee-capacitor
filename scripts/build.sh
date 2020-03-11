WORKSPACE=${WORKSPACE-$PWD}
source ${WORKSPACE}/version.txt
BUGSEE_PLUGIN_BUILD=`git rev-parse --short HEAD`

echo "Cleaning target directory..."

rm -rf ${WORKSPACE}/dist
mkdir -p ${WORKSPACE}/dist
mkdir -p ${WORKSPACE}/dist/src/ios
mkdir -p ${WORKSPACE}/dist/src/android
mkdir -p ${WORKSPACE}/dist/www

echo "Copying assets..."

cp ${WORKSPACE}/src/plugin/src/android/* ${WORKSPACE}/dist/src/android/
cp ${WORKSPACE}/src/plugin/src/ios/* ${WORKSPACE}/dist/src/ios/
cp ${WORKSPACE}/src/plugin/templates/* ${WORKSPACE}/dist/

echo "Injecting versions..."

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

sed -e "s/BUGSEE_PLUGIN_VERSION/${BUGSEE_PLUGIN_VERSION}/g" "${WORKSPACE}/src/plugin/templates/plugin.xml" > "${WORKSPACE}/dist/plugin.xml"
sed -e "s/BUGSEE_PLUGIN_VERSION/${BUGSEE_PLUGIN_VERSION}/g" "${WORKSPACE}/src/plugin/templates/package.json" > "${WORKSPACE}/dist/package.json"
sed -e "s/IOS_VERSION/${IOS_VERSION}/g" -e "s/ANDROID_VERSION/${ANDROID_VERSION}/g" "${WORKSPACE}/src/plugin/templates/README.md" > "${WORKSPACE}/dist/README.md"

echo "Downloading native SDKs:"

echo "- iOS..."

# IOS
mkdir -p temp
cd temp
if [ ${IOS_VERSION} == "latest" ]
then
curl -s http://download.bugsee.com/sdk/ios/Bugsee.zip > Bugsee.zip
else
curl -s http://download.bugsee.com/sdk/ios/Bugsee-${IOS_VERSION}.zip > Bugsee.zip
fi
unzip -q Bugsee.zip
cp -R Bugsee.framework/Headers/* ${WORKSPACE}/dist/src/ios
cp Bugsee.framework/Bugsee ${WORKSPACE}/dist/src/ios/Bugsee.a
cd ..
rm -rf temp


echo "- Android..."

# ANDROID
mkdir -p temp
cd temp
curl -s https://repo1.maven.org/maven2/com/bugsee/bugsee-android/${ANDROID_VERSION}/bugsee-android-${ANDROID_VERSION}.aar > bugsee.aar
cp -R bugsee.aar ${WORKSPACE}/dist/src/android
cd ..
rm -rf temp


echo "Building JS from TS..."

npm run -s build


echo "Build completed."