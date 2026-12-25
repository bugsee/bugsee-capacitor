// Generated from the option manifests the pinned SDKs publish; do not edit by hand.
// The typed launch options: a camelCase name per option of the pinned SDK versions (see tools/options/generate.mjs for the rules).

/** Options both platforms have: set them at the top level of the launch options. */
export interface SharedLaunchOptions {
  /** Option `com.bugsee.option.capture.breadcrumbs`. Default: false. */
  captureBreadcrumbs?: boolean;
  /** Option `com.bugsee.option.capture.breadcrumbs.extras`. Default: false. */
  captureBreadcrumbsExtras?: boolean;
  /** Option `com.bugsee.option.capture.crash-signals`. Default: 128. */
  captureCrashSignals?: number;
  /** Option `com.bugsee.option.capture.logs`. Default: true. */
  captureLogs?: boolean;
  /** Option `com.bugsee.option.capture.logs.level`. Default: Verbose. */
  captureLogsLevel?: 'Debug' | 'Error' | 'Info' | 'Verbose' | 'Warning';
  /** Option `com.bugsee.option.capture.network`. Default: true. */
  captureNetwork?: boolean;
  /** Option `com.bugsee.option.capture.network.body-size-limit`. Default: 20480. */
  captureNetworkBodySizeLimit?: number;
  /** Option `com.bugsee.option.capture.network.body-without-type`. Default: false. */
  captureNetworkBodyWithoutType?: boolean;
  /** Option `com.bugsee.option.capture.network.default-sanitizer`. Default: true. */
  captureNetworkDefaultSanitizer?: boolean;
  /** Option `com.bugsee.option.capture.network.on-launch`. Default: false. */
  captureNetworkOnLaunch?: boolean;
  /** Option `com.bugsee.option.capture.screenshot`. Default: true. */
  captureScreenshot?: boolean;
  /** Option `com.bugsee.option.capture.screenshot.scale`. Default: 1. */
  captureScreenshotScale?: number;
  /** Option `com.bugsee.option.capture.video`. Default: true. */
  captureVideo?: boolean;
  /** Option `com.bugsee.option.capture.video.adaptive`. Default: Android false, iOS true. */
  captureVideoAdaptive?: boolean;
  /** Option `com.bugsee.option.capture.video.frame-rate`. Default: High. Not on iOS: Raw (refused there). */
  captureVideoFrameRate?: 'High' | 'Low' | 'Medium' | 'Raw';
  /** Option `com.bugsee.option.capture.video.quality`. Default: Default. */
  captureVideoQuality?: 'Default' | 'High' | 'Medium';
  /** Option `com.bugsee.option.capture.video.scale`. Default: 1. */
  captureVideoScale?: number;
  /** Option `com.bugsee.option.capture.view-hierarchy`. Default: true. */
  captureViewHierarchy?: boolean;
  /** Option `com.bugsee.option.capture.webview.advanced`. Default: true. */
  captureWebviewAdvanced?: boolean;
  /** Option `com.bugsee.option.capture.webview.report-trigger`. Default: false. */
  captureWebviewReportTrigger?: boolean;
  /** Option `com.bugsee.option.config.duration`. Default: 60. */
  configDuration?: number;
  /** Option `com.bugsee.option.config.max-data-size`. Default: 150. */
  configMaxDataSize?: number;
  /** Option `com.bugsee.option.config.max-pending-report-age`. Default: 30. */
  configMaxPendingReportAge?: number;
  /** Option `com.bugsee.option.config.max-pending-reports`. Default: 30. */
  configMaxPendingReports?: number;
  /** Option `com.bugsee.option.config.notify-flush-delay`. Default: 0. */
  configNotifyFlushDelay?: number;
  /** Option `com.bugsee.option.config.wifi-only-upload`. Default: false. */
  configWifiOnlyUpload?: boolean;
  /** Option `com.bugsee.option.detect.anomaly`. Default: false. */
  detectAnomaly?: boolean;
  /** Option `com.bugsee.option.detect.crash`. Default: true. */
  detectCrash?: boolean;
  /** Option `com.bugsee.option.detect.early-crash`. Default: true. */
  detectEarlyCrash?: boolean;
  /** Option `com.bugsee.option.detect.exit`. Default: true. */
  detectExit?: boolean;
  /** Option `com.bugsee.option.detect.frustration`. Default: false. */
  detectFrustration?: boolean;
  /** Option `com.bugsee.option.detect.hang`. Default: false. */
  detectHang?: boolean;
  /** Option `com.bugsee.option.detect.hang.level.fair`. Default: 3000. */
  detectHangLevelFair?: number;
  /** Option `com.bugsee.option.detect.hang.level.medium`. Default: 5000. */
  detectHangLevelMedium?: number;
  /** Option `com.bugsee.option.detect.hang.level.severe`. Default: 10000. */
  detectHangLevelSevere?: number;
  /** Option `com.bugsee.option.detect.http-errors`. Default: false. */
  detectHttpErrors?: boolean;
  /** Option `com.bugsee.option.detect.main_thread_misuse`. Default: false. */
  detectMainThreadMisuse?: boolean;
  /** Option `com.bugsee.option.performance.adaptive-sampling`. Default: true. */
  performanceAdaptiveSampling?: boolean;
  /** Option `com.bugsee.option.performance.enabled`. Default: true. */
  performanceEnabled?: boolean;
  /** Option `com.bugsee.option.performance.sample-rate`. Default: 0.01. */
  performanceSampleRate?: number;
  /** Option `com.bugsee.option.reporting.defaults.bug-priority`. Default: High. `VeryLow` (Android) and `Low` (iOS) are the same value; either name works on both. */
  reportingDefaultsBugPriority?: 'Blocker' | 'Critical' | 'High' | 'Low' | 'Medium' | 'VeryLow';
  /** Option `com.bugsee.option.reporting.defaults.crash-priority`. Default: Blocker. `VeryLow` (Android) and `Low` (iOS) are the same value; either name works on both. */
  reportingDefaultsCrashPriority?: 'Blocker' | 'Critical' | 'High' | 'Low' | 'Medium' | 'VeryLow';
  /** Option `com.bugsee.option.reporting.defaults.error-priority`. Default: High. `VeryLow` (Android) and `Low` (iOS) are the same value; either name works on both. */
  reportingDefaultsErrorPriority?: 'Blocker' | 'Critical' | 'High' | 'Low' | 'Medium' | 'VeryLow';
  /** Option `com.bugsee.option.reporting.triggers.screenshot`. Default: false. */
  reportingTriggersScreenshot?: boolean;
  /** Option `com.bugsee.option.reporting.triggers.shake`. Default: false. */
  reportingTriggersShake?: boolean;
  /** Option `com.bugsee.option.reporting.ui.description-required`. Default: false. */
  reportingUiDescriptionRequired?: boolean;
  /** Option `com.bugsee.option.reporting.ui.email-required`. Default: false. */
  reportingUiEmailRequired?: boolean;
  /** Option `com.bugsee.option.reporting.ui.labels-enabled`. Default: false. */
  reportingUiLabelsEnabled?: boolean;
  /** Option `com.bugsee.option.reporting.ui.labels-required`. Default: false. */
  reportingUiLabelsRequired?: boolean;
  /** Option `com.bugsee.option.reporting.ui.priority-selector-enabled`. Default: false. */
  reportingUiPrioritySelectorEnabled?: boolean;
  /** Option `com.bugsee.option.reporting.ui.summary-required`. Default: false. */
  reportingUiSummaryRequired?: boolean;
}

/** Options only the iOS SDK has: set them under `ios`. On Android the section is read and its names are checked, it counts in the typed-versus-raw conflict check, then it is dropped (its keys are named in the `dropped` diagnostic, which lists at most 20 dropped keys, then the non-forwarded ones). */
export interface IosLaunchOptions {
  /** Option `com.bugsee.option.capture.avplayer`. Default: false. */
  captureAvplayer?: boolean;
  /** Option `com.bugsee.option.capture.bluetooth-status`. Default: false. */
  captureBluetoothStatus?: boolean;
  /** Option `com.bugsee.option.capture.camera-preview`. Default: false. */
  captureCameraPreview?: boolean;
  /** Option `com.bugsee.option.capture.crash-handler-type`. Default: MachAndBSD. */
  captureCrashHandlerType?: 'BSD' | 'Mach' | 'MachAndBSD';
  /** Option `com.bugsee.option.capture.device-network-names`. Default: false. */
  captureDeviceNetworkNames?: boolean;
  /** Option `com.bugsee.option.capture.disk-space`. Default: false. */
  captureDiskSpace?: boolean;
  /** Option `com.bugsee.option.capture.logs.oslog`. Default: false. */
  captureLogsOslog?: boolean;
  /** Option `com.bugsee.option.capture.on-device-symbolication`. Default: false. */
  captureOnDeviceSymbolication?: boolean;
  /** Option `com.bugsee.option.capture.sample-buffer-display-layer`. Default: false. */
  captureSampleBufferDisplayLayer?: boolean;
  /** Option `com.bugsee.option.capture.status-bar-info`. Default: false. */
  captureStatusBarInfo?: boolean;
  /** Option `com.bugsee.option.capture.video.max-frame-rate`. Default: 0. */
  captureVideoMaxFrameRate?: number;
  /** Option `com.bugsee.option.capture.video.min-frame-rate`. Default: 0. */
  captureVideoMinFrameRate?: number;
  /** Option `com.bugsee.option.capture.video.privacy-blur`. Default: true. */
  captureVideoPrivacyBlur?: boolean;
  /** Option `com.bugsee.option.capture.websocket`. Default: true. */
  captureWebsocket?: boolean;
  /** Option `com.bugsee.option.config.build-target`. Default: null. */
  configBuildTarget?: string | null;
  /** Option `com.bugsee.option.config.build-type`. Default: null. */
  configBuildType?: string | null;
  /** Option `com.bugsee.option.config.data-encryption`. Default: None. */
  configDataEncryption?: 'EndToEnd' | 'None' | 'OnDevice';
  /** Option `com.bugsee.option.detect.crash.fill_empty_exception_stacks`. Default: false. */
  detectCrashFillEmptyExceptionStacks?: boolean;
  /** Option `com.bugsee.option.detect.crash.swift_async_stacktraces`. Default: true. */
  detectCrashSwiftAsyncStacktraces?: boolean;
  /** Option `com.bugsee.option.reporting.ui.style`. Default: System. */
  reportingUiStyle?: 'BasedOnStatusBar' | 'Dusk' | 'Light' | 'System';
}

/** Options only the Android SDK has: set them under `android`. On iOS the section is read and its names are checked, it counts in the typed-versus-raw conflict check, then it is dropped (its keys are named in the `dropped` diagnostic, which lists at most 20 dropped keys, then the non-forwarded ones). */
export interface AndroidLaunchOptions {
  /**
   * Option `com.bugsee.option.capture.logs.allsources`. Default: false.
   * @deprecated since 7.7.0.
   */
  captureLogsAllsources?: boolean;
  /** Option `com.bugsee.option.capture.respect-flag-secure`. Default: true. */
  captureRespectFlagSecure?: boolean;
  /** Option `com.bugsee.option.capture.video.custom-muxer`. Default: false. */
  captureVideoCustomMuxer?: boolean;
  /** Option `com.bugsee.option.capture.video.fullscreen-keep-running`. Default: true. */
  captureVideoFullscreenKeepRunning?: boolean;
  /** Option `com.bugsee.option.capture.video.fullscreen-remember-decision`. Default: true. */
  captureVideoFullscreenRememberDecision?: boolean;
  /** Option `com.bugsee.option.capture.video.mode`. Default: V2. */
  captureVideoMode?: 'DirectBuffers' | 'Fullscreen' | 'None' | 'V1' | 'V2';
  /** Option `com.bugsee.option.capture.video.secure-scrolling`. Default: false. */
  captureVideoSecureScrolling?: boolean;
  /**
   * Option `com.bugsee.option.capture.webview.domain-allowlist`. Default: "".
   * @deprecated since 7.1.2.
   */
  captureWebviewDomainAllowlist?: string;
  /** Option `com.bugsee.option.config.report-handler-callback-timeout`. Default: 30. */
  configReportHandlerCallbackTimeout?: number;
  /** Option `com.bugsee.option.config.report-processing-in-process`. Default: true. */
  configReportProcessingInProcess?: boolean;
  /** Option `com.bugsee.option.crash-ndk.tombstone-logs`. Default: false. */
  crashNdkTombstoneLogs?: boolean;
  /** Option `com.bugsee.option.detect.anr.sampling`. Default: true. */
  detectAnrSampling?: boolean;
  /** Option `com.bugsee.option.detect.crash-ndk`. Default: true. */
  detectCrashNdk?: boolean;
  /** Option `com.bugsee.option.detect.exit.bg_low_memory_as_error`. Default: false. */
  detectExitBgLowMemoryAsError?: boolean;
  /** Option `com.bugsee.option.detect.exit.dependency_died`. Default: false. */
  detectExitDependencyDied?: boolean;
  /** Option `com.bugsee.option.detect.exit.excessive_resource_usage`. Default: false. */
  detectExitExcessiveResourceUsage?: boolean;
  /** Option `com.bugsee.option.detect.exit.low_memory`. Default: true. */
  detectExitLowMemory?: boolean;
  /** Option `com.bugsee.option.detect.exit.memory_limit`. Default: true. */
  detectExitMemoryLimit?: boolean;
  /** Option `com.bugsee.option.detect.exit.not_responding`. Default: true. */
  detectExitNotResponding?: boolean;
  /** Option `com.bugsee.option.detect.exit.not_responding.as_crash`. Default: false. */
  detectExitNotRespondingAsCrash?: boolean;
  /** Option `com.bugsee.option.detect.exit.other`. Default: false. */
  detectExitOther?: boolean;
  /** Option `com.bugsee.option.detect.exit.package_state_changed`. Default: false. */
  detectExitPackageStateChanged?: boolean;
  /** Option `com.bugsee.option.detect.exit.package_updated`. Default: false. */
  detectExitPackageUpdated?: boolean;
  /** Option `com.bugsee.option.detect.exit.permission_changed`. Default: false. */
  detectExitPermissionChanged?: boolean;
  /** Option `com.bugsee.option.detect.exit.unknown`. Default: false. */
  detectExitUnknown?: boolean;
  /** Option `com.bugsee.option.detect.exit.user_requested`. Default: false. */
  detectExitUserRequested?: boolean;
  /** Option `com.bugsee.option.detect.exit.user_was_stopped`. Default: false. */
  detectExitUserWasStopped?: boolean;
  /** Option `com.bugsee.option.detect.hang.sampling`. Default: true. */
  detectHangSampling?: boolean;
  /** Option `com.bugsee.option.detect.memory_leaks`. Default: true. */
  detectMemoryLeaks?: boolean;
  /** Option `com.bugsee.option.detect.memory_leaks.deep_sample_rate`. Default: 1. */
  detectMemoryLeaksDeepSampleRate?: number;
  /** Option `com.bugsee.option.detect.memory_leaks.mode`. Default: FAST. */
  detectMemoryLeaksMode?: 'DEEP_DEBUG_ONLY' | 'DEEP_EVERYWHERE' | 'FAST';
  /** Option `com.bugsee.option.detect.thread_leaks`. Default: false. */
  detectThreadLeaks?: boolean;
  /** Option `com.bugsee.option.performance.upload-mode`. Default: "batched". */
  performanceUploadMode?: string;
  /** Option `com.bugsee.option.reporting.triggers.broadcast`. Default: false. */
  reportingTriggersBroadcast?: boolean;
  /** Option `com.bugsee.option.reporting.triggers.notification-bar`. Default: false. */
  reportingTriggersNotificationBar?: boolean;
}

/** Typed name -> raw option key, per section. */
export const typedOptionNames = {
  shared: {
    captureBreadcrumbs: 'com.bugsee.option.capture.breadcrumbs',
    captureBreadcrumbsExtras: 'com.bugsee.option.capture.breadcrumbs.extras',
    captureCrashSignals: 'com.bugsee.option.capture.crash-signals',
    captureLogs: 'com.bugsee.option.capture.logs',
    captureLogsLevel: 'com.bugsee.option.capture.logs.level',
    captureNetwork: 'com.bugsee.option.capture.network',
    captureNetworkBodySizeLimit: 'com.bugsee.option.capture.network.body-size-limit',
    captureNetworkBodyWithoutType: 'com.bugsee.option.capture.network.body-without-type',
    captureNetworkDefaultSanitizer: 'com.bugsee.option.capture.network.default-sanitizer',
    captureNetworkOnLaunch: 'com.bugsee.option.capture.network.on-launch',
    captureScreenshot: 'com.bugsee.option.capture.screenshot',
    captureScreenshotScale: 'com.bugsee.option.capture.screenshot.scale',
    captureVideo: 'com.bugsee.option.capture.video',
    captureVideoAdaptive: 'com.bugsee.option.capture.video.adaptive',
    captureVideoFrameRate: 'com.bugsee.option.capture.video.frame-rate',
    captureVideoQuality: 'com.bugsee.option.capture.video.quality',
    captureVideoScale: 'com.bugsee.option.capture.video.scale',
    captureViewHierarchy: 'com.bugsee.option.capture.view-hierarchy',
    captureWebviewAdvanced: 'com.bugsee.option.capture.webview.advanced',
    captureWebviewReportTrigger: 'com.bugsee.option.capture.webview.report-trigger',
    configDuration: 'com.bugsee.option.config.duration',
    configMaxDataSize: 'com.bugsee.option.config.max-data-size',
    configMaxPendingReportAge: 'com.bugsee.option.config.max-pending-report-age',
    configMaxPendingReports: 'com.bugsee.option.config.max-pending-reports',
    configNotifyFlushDelay: 'com.bugsee.option.config.notify-flush-delay',
    configWifiOnlyUpload: 'com.bugsee.option.config.wifi-only-upload',
    detectAnomaly: 'com.bugsee.option.detect.anomaly',
    detectCrash: 'com.bugsee.option.detect.crash',
    detectEarlyCrash: 'com.bugsee.option.detect.early-crash',
    detectExit: 'com.bugsee.option.detect.exit',
    detectFrustration: 'com.bugsee.option.detect.frustration',
    detectHang: 'com.bugsee.option.detect.hang',
    detectHangLevelFair: 'com.bugsee.option.detect.hang.level.fair',
    detectHangLevelMedium: 'com.bugsee.option.detect.hang.level.medium',
    detectHangLevelSevere: 'com.bugsee.option.detect.hang.level.severe',
    detectHttpErrors: 'com.bugsee.option.detect.http-errors',
    detectMainThreadMisuse: 'com.bugsee.option.detect.main_thread_misuse',
    performanceAdaptiveSampling: 'com.bugsee.option.performance.adaptive-sampling',
    performanceEnabled: 'com.bugsee.option.performance.enabled',
    performanceSampleRate: 'com.bugsee.option.performance.sample-rate',
    reportingDefaultsBugPriority: 'com.bugsee.option.reporting.defaults.bug-priority',
    reportingDefaultsCrashPriority: 'com.bugsee.option.reporting.defaults.crash-priority',
    reportingDefaultsErrorPriority: 'com.bugsee.option.reporting.defaults.error-priority',
    reportingTriggersScreenshot: 'com.bugsee.option.reporting.triggers.screenshot',
    reportingTriggersShake: 'com.bugsee.option.reporting.triggers.shake',
    reportingUiDescriptionRequired: 'com.bugsee.option.reporting.ui.description-required',
    reportingUiEmailRequired: 'com.bugsee.option.reporting.ui.email-required',
    reportingUiLabelsEnabled: 'com.bugsee.option.reporting.ui.labels-enabled',
    reportingUiLabelsRequired: 'com.bugsee.option.reporting.ui.labels-required',
    reportingUiPrioritySelectorEnabled: 'com.bugsee.option.reporting.ui.priority-selector-enabled',
    reportingUiSummaryRequired: 'com.bugsee.option.reporting.ui.summary-required',
  },
  ios: {
    captureAvplayer: 'com.bugsee.option.capture.avplayer',
    captureBluetoothStatus: 'com.bugsee.option.capture.bluetooth-status',
    captureCameraPreview: 'com.bugsee.option.capture.camera-preview',
    captureCrashHandlerType: 'com.bugsee.option.capture.crash-handler-type',
    captureDeviceNetworkNames: 'com.bugsee.option.capture.device-network-names',
    captureDiskSpace: 'com.bugsee.option.capture.disk-space',
    captureLogsOslog: 'com.bugsee.option.capture.logs.oslog',
    captureOnDeviceSymbolication: 'com.bugsee.option.capture.on-device-symbolication',
    captureSampleBufferDisplayLayer: 'com.bugsee.option.capture.sample-buffer-display-layer',
    captureStatusBarInfo: 'com.bugsee.option.capture.status-bar-info',
    captureVideoMaxFrameRate: 'com.bugsee.option.capture.video.max-frame-rate',
    captureVideoMinFrameRate: 'com.bugsee.option.capture.video.min-frame-rate',
    captureVideoPrivacyBlur: 'com.bugsee.option.capture.video.privacy-blur',
    captureWebsocket: 'com.bugsee.option.capture.websocket',
    configBuildTarget: 'com.bugsee.option.config.build-target',
    configBuildType: 'com.bugsee.option.config.build-type',
    configDataEncryption: 'com.bugsee.option.config.data-encryption',
    detectCrashFillEmptyExceptionStacks: 'com.bugsee.option.detect.crash.fill_empty_exception_stacks',
    detectCrashSwiftAsyncStacktraces: 'com.bugsee.option.detect.crash.swift_async_stacktraces',
    reportingUiStyle: 'com.bugsee.option.reporting.ui.style',
  },
  android: {
    captureLogsAllsources: 'com.bugsee.option.capture.logs.allsources',
    captureRespectFlagSecure: 'com.bugsee.option.capture.respect-flag-secure',
    captureVideoCustomMuxer: 'com.bugsee.option.capture.video.custom-muxer',
    captureVideoFullscreenKeepRunning: 'com.bugsee.option.capture.video.fullscreen-keep-running',
    captureVideoFullscreenRememberDecision: 'com.bugsee.option.capture.video.fullscreen-remember-decision',
    captureVideoMode: 'com.bugsee.option.capture.video.mode',
    captureVideoSecureScrolling: 'com.bugsee.option.capture.video.secure-scrolling',
    captureWebviewDomainAllowlist: 'com.bugsee.option.capture.webview.domain-allowlist',
    configReportHandlerCallbackTimeout: 'com.bugsee.option.config.report-handler-callback-timeout',
    configReportProcessingInProcess: 'com.bugsee.option.config.report-processing-in-process',
    crashNdkTombstoneLogs: 'com.bugsee.option.crash-ndk.tombstone-logs',
    detectAnrSampling: 'com.bugsee.option.detect.anr.sampling',
    detectCrashNdk: 'com.bugsee.option.detect.crash-ndk',
    detectExitBgLowMemoryAsError: 'com.bugsee.option.detect.exit.bg_low_memory_as_error',
    detectExitDependencyDied: 'com.bugsee.option.detect.exit.dependency_died',
    detectExitExcessiveResourceUsage: 'com.bugsee.option.detect.exit.excessive_resource_usage',
    detectExitLowMemory: 'com.bugsee.option.detect.exit.low_memory',
    detectExitMemoryLimit: 'com.bugsee.option.detect.exit.memory_limit',
    detectExitNotResponding: 'com.bugsee.option.detect.exit.not_responding',
    detectExitNotRespondingAsCrash: 'com.bugsee.option.detect.exit.not_responding.as_crash',
    detectExitOther: 'com.bugsee.option.detect.exit.other',
    detectExitPackageStateChanged: 'com.bugsee.option.detect.exit.package_state_changed',
    detectExitPackageUpdated: 'com.bugsee.option.detect.exit.package_updated',
    detectExitPermissionChanged: 'com.bugsee.option.detect.exit.permission_changed',
    detectExitUnknown: 'com.bugsee.option.detect.exit.unknown',
    detectExitUserRequested: 'com.bugsee.option.detect.exit.user_requested',
    detectExitUserWasStopped: 'com.bugsee.option.detect.exit.user_was_stopped',
    detectHangSampling: 'com.bugsee.option.detect.hang.sampling',
    detectMemoryLeaks: 'com.bugsee.option.detect.memory_leaks',
    detectMemoryLeaksDeepSampleRate: 'com.bugsee.option.detect.memory_leaks.deep_sample_rate',
    detectMemoryLeaksMode: 'com.bugsee.option.detect.memory_leaks.mode',
    detectThreadLeaks: 'com.bugsee.option.detect.thread_leaks',
    performanceUploadMode: 'com.bugsee.option.performance.upload-mode',
    reportingTriggersBroadcast: 'com.bugsee.option.reporting.triggers.broadcast',
    reportingTriggersNotificationBar: 'com.bugsee.option.reporting.triggers.notification-bar',
  },
} as const;

/** For each shared enum option (raw key): the constant name a typed name means on each platform (the same name, or a declared alias). A name absent here is not available there. */
export const sharedEnumNames: Readonly<Record<string, { readonly android: Readonly<Record<string, string>>; readonly ios: Readonly<Record<string, string>> }>> = {
  'com.bugsee.option.capture.logs.level': {
    android: {
      'Debug': 'Debug',
      'Error': 'Error',
      'Info': 'Info',
      'Verbose': 'Verbose',
      'Warning': 'Warning',
    },
    ios: {
      'Debug': 'Debug',
      'Error': 'Error',
      'Info': 'Info',
      'Verbose': 'Verbose',
      'Warning': 'Warning',
    },
  },
  'com.bugsee.option.capture.video.frame-rate': {
    android: {
      'High': 'High',
      'Low': 'Low',
      'Medium': 'Medium',
      'Raw': 'Raw',
    },
    ios: {
      'High': 'High',
      'Low': 'Low',
      'Medium': 'Medium',
    },
  },
  'com.bugsee.option.capture.video.quality': {
    android: {
      'Default': 'Default',
      'High': 'High',
      'Medium': 'Medium',
    },
    ios: {
      'Default': 'Default',
      'High': 'High',
      'Medium': 'Medium',
    },
  },
  'com.bugsee.option.reporting.defaults.bug-priority': {
    android: {
      'Blocker': 'Blocker',
      'Critical': 'Critical',
      'High': 'High',
      'Low': 'VeryLow',
      'Medium': 'Medium',
      'VeryLow': 'VeryLow',
    },
    ios: {
      'Blocker': 'Blocker',
      'Critical': 'Critical',
      'High': 'High',
      'Low': 'Low',
      'Medium': 'Medium',
      'VeryLow': 'Low',
    },
  },
  'com.bugsee.option.reporting.defaults.crash-priority': {
    android: {
      'Blocker': 'Blocker',
      'Critical': 'Critical',
      'High': 'High',
      'Low': 'VeryLow',
      'Medium': 'Medium',
      'VeryLow': 'VeryLow',
    },
    ios: {
      'Blocker': 'Blocker',
      'Critical': 'Critical',
      'High': 'High',
      'Low': 'Low',
      'Medium': 'Medium',
      'VeryLow': 'Low',
    },
  },
  'com.bugsee.option.reporting.defaults.error-priority': {
    android: {
      'Blocker': 'Blocker',
      'Critical': 'Critical',
      'High': 'High',
      'Low': 'VeryLow',
      'Medium': 'Medium',
      'VeryLow': 'VeryLow',
    },
    ios: {
      'Blocker': 'Blocker',
      'Critical': 'Critical',
      'High': 'High',
      'Low': 'Low',
      'Medium': 'Medium',
      'VeryLow': 'Low',
    },
  },
};
