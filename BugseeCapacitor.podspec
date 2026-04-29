require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name             = 'BugseeCapacitor'
  s.version          = package['version']
  s.summary          = package['description']
  s.license          = package['license']
  s.homepage         = package['repository']['url']
  s.author           = package['author']
  s.source           = { :git => package['repository']['url'], :tag => s.version.to_s }
  # Same source path as the SPM target (`Package.swift` → `BugseePlugin`).
  s.source_files     = 'ios/Sources/BugseePlugin/**/*.{swift,h,m,c,cc,mm,cpp}'
  s.ios.deployment_target = '13.0'
  s.dependency 'Capacitor'
  s.dependency 'Bugsee', '~> 6.1.2'
  s.frameworks   = 'AVFoundation', 'CoreGraphics', 'CoreMedia', 'CoreMotion',
                   'CoreTelephony', 'Foundation', 'MobileCoreServices',
                   'SystemConfiguration', 'UIKit'
  s.libraries    = 'c++'
  s.swift_version = '5.1'
end
