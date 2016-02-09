
mkdir -p temp
cd temp
curl http://download.bugsee.com/sdk/ios/Bugsee.zip > Bugsee.zip
unzip Bugsee.zip
cp -R Bugsee.bundle ../src/ios
cp -R Bugsee.framework/Headers/* ../src/ios
cp Bugsee.framework/Bugsee ../src/ios/Bugsee.a
cd ..
rm -rf temp
