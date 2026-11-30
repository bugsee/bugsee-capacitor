# Skeleton: replaced by the iOS plugin in part 5.
# The Bugsee SDK is SPM-only; CocoaPods hosts get the published xcframework zip.
# Versions are pinned in ../../versions.json; tests/pins.test.ts fails on drift.
Pod::Spec.new do |s|
  s.name = 'BugseeCapacitor'
  s.version = '0.0.0'
  s.summary = 'Bugsee SDK for Capacitor'
  s.ios.deployment_target = '15.0'
  s.source = { :http => 'https://download.bugsee.com/sdk/ios/spm/Bugsee-7.1.0.zip', :sha256 => 'ab519c2448cace511456bcdef2b5b3ad5abc02d1336b4c9c59d8b404ea1731ff' }
end
