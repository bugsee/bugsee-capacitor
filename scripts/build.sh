WORKSPACE=${WORKSPACE-$PWD}
source ${WORKSPACE}/version.txt
BUGSEE_PLUGIN_BUILD=`git rev-parse --short HEAD`

cat > ${WORKSPACE}/src/plugin/src/ios/BugseePluginVersion.h <<INJ
#define BUGSEE_PLUGIN_VERSION  @"${BUGSEE_PLUGIN_VERSION}"
#define BUGSEE_PLUGIN_BUILD @"${BUGSEE_PLUGIN_BUILD}-${BUILD_NUMBER}"
INJ

cat > ${WORKSPACE}/src/plugin/src/android/BugseePluginVersion.java <<INJ2
package com.bugsee.cordova;

public class BugseePluginVersion {
	public static String VERSION = "${BUGSEE_PLUGIN_VERSION}";
	public static String BUILD = "${BUGSEE_PLUGIN_BUILD}-${BUILD_NUMBER}";
}
INJ2

sed -e "s/BUGSEE_PLUGIN_VERSION/${BUGSEE_PLUGIN_VERSION}/g" "${WORKSPACE}/src/plugin/templates/plugin.xml" > "${WORKSPACE}/src/plugin/plugin.xml"
sed -e "s/BUGSEE_PLUGIN_VERSION/${BUGSEE_PLUGIN_VERSION}/g" "${WORKSPACE}/src/plugin/templates/package.json" > "${WORKSPACE}/src/plugin/package.json"
sed -e "s/IOS_VERSION/${IOS_VERSION}/g" -e "s/ANDROID_VERSION/${ANDROID_VERSION}/g" "${WORKSPACE}/src/plugin/templates/README.md" > "${WORKSPACE}/src/plugin/README.md"

# IOS
mkdir -p temp
cd temp
if [ ${IOS_VERSION} == "latest" ]
then
curl http://download.bugsee.com/sdk/ios/Bugsee.zip > Bugsee.zip
else
curl http://download.bugsee.com/sdk/ios/Bugsee-${IOS_VERSION}.zip > Bugsee.zip
fi
unzip Bugsee.zip
cp -R Bugsee.framework/Headers/* ../src/plugin/src/ios
cp Bugsee.framework/Bugsee ../src/plugin/src/ios/Bugsee.a
cd ..
rm -rf temp

# ANDROID
mkdir -p temp
cd temp
curl http://repo1.maven.org/maven2/com/bugsee/bugsee-android/${ANDROID_VERSION}/bugsee-android-${ANDROID_VERSION}.aar > bugsee.aar
cp -R bugsee.aar ../src/plugin/src/android
cd ..
rm -rf temp


npm run -s build