
BUGSEE_PLUGIN_VERSION=`cat ${WORKSPACE}/version.txt`
BUGSEE_PLUGIN_BUILD=`git rev-parse --short HEAD`

cat > ${WORKSPACE}/src/ios/BugseePluginVersion.h <<INJ
#define BUGSEE_PLUGIN_VERSION  @"${BUGSEE_PLUGIN_VERSION}"
#define BUGSEE_PLUGIN_BUILD @"${BUGSEE_PLUGIN_BUILD}-${BUILD_NUMBER}"
INJ

sed -e "s/BUGSEE_PLUGIN_VERSION/${BUGSEE_PLUGIN_VERSION}/g" "${WORKSPACE}/plugin.xml.template" > "${WORKSPACE}/plugin.xml"
sed -e "s/BUGSEE_PLUGIN_VERSION/${BUGSEE_PLUGIN_VERSION}/g" "${WORKSPACE}/package.json.template" > "${WORKSPACE}/package.json"


mkdir -p temp
cd temp
curl http://download.bugsee.com/sdk/ios/Bugsee-${IOS_VERSION}.zip > Bugsee.zip
unzip Bugsee.zip
cp -R Bugsee.bundle ../src/ios
cp -R Bugsee.framework/Headers/* ../src/ios
cp Bugsee.framework/Bugsee ../src/ios/Bugsee.a
cd ..
rm -rf temp
