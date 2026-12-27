# Owned by the iOS work package. CocoaPods path for Capacitor 6 (Pods-only) hosts.
#
# The Bugsee SDK is SPM-only (its podspec is retired), so this pod brings the PUBLISHED
# xcframework zip itself. Versions and checksum are pinned in ../../versions.json;
# tests/pins.test.ts fails on drift.
#
# HOW: Capacitor 6 references a plugin pod with `:path` (a development pod). For those CocoaPods
# ignores `s.source` and does NOT run `prepare_command`, so the zip is fetched here, when the
# podspec is evaluated by `pod install` (a podspec is Ruby): download to a temp file, verify the
# SHA-256 against the pin below, extract `Bugsee.xcframework` into ios/Vendor, and point
# `vendored_frameworks` at it. A copy that fails the checksum is never used. Nothing is printed
# except fixed text. Air-gapped installs: set BUGSEE_IOS_SDK_ZIP to a local copy of
# the same zip; it is verified against the same checksum.
#
# Timeouts: curl connects within 20 s and finishes within 15 min. A lock file (ios/.bugsee-install.lock)
# serialises concurrent installs.
#
# SUPPORTED: `:path` installs only (what `npx cap sync` writes). Installing this pod from a git or
# http source would treat the Bugsee zip as the pod's own sources, which cannot work.
require 'digest'
require 'json'
require 'fileutils'
require 'tmpdir'

Pod::Spec.new do |s|
  s.name = 'BugseeCapacitor'
  s.version = '0.0.0'
  s.summary = 'Bugsee SDK for Capacitor'
  s.homepage = 'https://www.bugsee.com'
  s.license = { :type => 'MIT', :file => 'LICENSE' }
  s.author = 'Bugsee'
  s.ios.deployment_target = '15.0'
  s.source = { :http => 'https://download.bugsee.com/sdk/ios/spm/Bugsee-7.2.0.zip', :sha256 => 'c165a6f1281eb22d2a3a1d9eae5d2847ddbea56415da994ebf73474c9669d949' }

  # ---- fetch + verify the xcframework (development-pod workaround) ----
  # Every failure raises Pod::Informative with a LITERAL message: never a raw Errno or Ruby error
  # text, and never a path. Only the pinned zip and ios/Vendor are touched.
  root = File.dirname(File.expand_path(__FILE__))
  vendor = File.join(root, 'ios', 'Vendor')
  framework = File.join(vendor, 'Bugsee.xcframework')
  stamp = File.join(vendor, 'Bugsee.sha256')
  pinned = s.source[:sha256]
  # cause: nil, or Ruby prints the original Errno (with a path) under the literal message
  fail_with = lambda { |msg| raise Pod::Informative.new("BugseeCapacitor: #{msg}"), cause: nil }
  installed = lambda { File.directory?(framework) && File.exist?(stamp) && File.read(stamp).strip == pinned }

  # One error boundary around every installation step (checksum reads, lock, temp dir, copies): deliberate
  # Pod::Informative errors pass through; any other filesystem failure becomes a fixed literal message.
  begin
    unless installed.call
      begin
        lock = File.open(File.join(root, 'ios', '.bugsee-install.lock'), File::RDWR | File::CREAT, 0o644)
      rescue StandardError, SystemCallError
        fail_with.call('cannot write inside the plugin folder (read-only node_modules?); copy it somewhere writable or install the Bugsee SDK there first')
      end
      begin
        lock.flock(File::LOCK_EX)   # two concurrent `pod install`s: the second waits, then finds it installed
        unless installed.call
          Dir.mktmpdir('bugsee-sdk') do |tmp|
            zip = File.join(tmp, 'Bugsee.zip')
            local = ENV['BUGSEE_IOS_SDK_ZIP']
            if local && !local.empty?
              begin
                fail_with.call('BUGSEE_IOS_SDK_ZIP is not a readable file') unless File.file?(local) && File.readable?(local)
                FileUtils.cp(local, zip)
              rescue Pod::Informative
                raise
              rescue StandardError, SystemCallError
                fail_with.call('BUGSEE_IOS_SDK_ZIP could not be read')
              end
            else
              ok = system('curl', '--fail', '--silent', '--show-error', '--location', '--proto', '=https', '--tlsv1.2',
                          '--connect-timeout', '20', '--max-time', '900', '--retry', '3', '--output', zip, s.source[:http], out: File::NULL, err: File::NULL)   # tool output (it names the URL) is never shown
              fail_with.call('could not download the Bugsee iOS SDK (set BUGSEE_IOS_SDK_ZIP to a local copy to install offline)') unless ok
            end
            unless File.file?(zip) && Digest::SHA256.file(zip).hexdigest == pinned
              fail_with.call('the Bugsee iOS SDK archive does not match the pinned SHA-256; refusing to use it')
            end
            extract = File.join(tmp, 'x')
            FileUtils.mkdir_p(extract)
            ok = system('unzip', '-q', zip, 'Bugsee.xcframework/*', '-d', extract, out: File::NULL, err: File::NULL)
            fail_with.call('could not extract the Bugsee iOS SDK archive') unless ok && File.directory?(File.join(extract, 'Bugsee.xcframework'))
            begin
              stage = "#{vendor}.tmp#{Process.pid}"
              FileUtils.rm_rf(stage)
              FileUtils.mkdir_p(stage)
              FileUtils.mv(File.join(extract, 'Bugsee.xcframework'), File.join(stage, 'Bugsee.xcframework'))
              File.write(File.join(stage, 'Bugsee.sha256'), pinned)
              FileUtils.rm_rf(vendor)
              File.rename(stage, vendor)
            rescue StandardError, SystemCallError
              fail_with.call('could not install the Bugsee iOS SDK into the plugin folder')
            end
          end
        end
      ensure
        lock.flock(File::LOCK_UN)
        lock.close
      end
    end
  rescue Pod::Informative
    raise
  rescue StandardError, SystemCallError
    fail_with.call('could not access the Bugsee iOS SDK install files; check that the plugin folder is readable and writable')
  end

  # The version of Capacitor's iOS runtime (contract A12, wrapper context key `capacitor-native`). Capacitor exports none at run time, so it is read
  # here, from the installed @capacitor/ios package, each time the Podfile is installed (a podspec is Ruby, evaluated by `pod install`), and written
  # into the Info.plist of this pod's framework, where the plugin reads it. The package sits beside this one in node_modules (the folders are
  # joined without resolving links, so a pnpm or workspace link finds its host's node_modules), or in a node_modules above the Podfile. Anything
  # that is not found or not semver-shaped records nothing and the wrapper reports `unknown`. Never fails the install.
  capacitor_ios_version = lambda do
    begin
      candidates = [File.expand_path('../../@capacitor/ios/package.json', root)]
      installation_root = (Pod::Config.instance.installation_root.to_s if defined?(Pod::Config) && Pod::Config.respond_to?(:instance))
      unless installation_root.nil? || installation_root.empty?
        dir = File.expand_path(installation_root)
        loop do
          candidates << File.join(dir, 'node_modules', '@capacitor', 'ios', 'package.json')
          parent = File.dirname(dir)
          break if parent == dir
          dir = parent
        end
      end
      candidates.each do |manifest|
        next unless File.file?(manifest)
        version = JSON.parse(File.read(manifest, 65_536))['version']
        next unless version.is_a?(String)
        version = version.strip
        return version if version.length <= 64 && version =~ /\A[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.+-]*)?\z/
        return nil
      end
    rescue StandardError, SystemCallError
      nil
    end
    nil
  end.call
  s.info_plist = { 'BugseeCapacitorNativeVersion' => capacitor_ios_version } unless capacitor_ios_version.nil?

  s.swift_version = '5.9'
  s.source_files = 'ios/Sources/BugseePlugin/**/*.swift'
  s.vendored_frameworks = 'ios/Vendor/Bugsee.xcframework'
  # The pod is a dynamic framework (the Capacitor 6 Podfile uses use_frameworks!): CocoaPods links a
  # vendored framework into the app target only, so the plugin framework must link it itself.
  s.pod_target_xcconfig = { 'OTHER_LDFLAGS' => '$(inherited) -framework Bugsee' }
  s.dependency 'Capacitor'
end
