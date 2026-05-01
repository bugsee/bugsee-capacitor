import { LogLevel, Severity, VideoMode, VideoQuality, MaybeNil } from "./common/types";
import { getRuntimeVersion } from "./common/utils";
import { DEFAULT_NETWORK_BODY_SIZE_LIMIT } from "./network/constants";
import { getBuildId, getWrapperVersion } from "./version";

/**
 * Unified launch options for the Bugsee Capacitor plugin — one class,
 * one set of setters, one canonical key per option, shared verbatim
 * across iOS and Android.
 *
 * Each setter writes a single key into the option map. The native
 * side per-platform decides what to do with that key:
 *
 * - **Android (Bugsee SDK 7.x)** consumes the 7.x manifest keys
 *   (`com.bugsee.option.*`) directly — they map 1:1 to `Options.*`
 *   constants in the SDK.
 *
 * - **iOS (Bugsee SDK 6.x, until 7.x ships)** translates the 7.x
 *   keys into their iOS 6.x equivalents inside `BugseePlugin.m`.
 *   When iOS 7.x lands, that translator can be deleted in one stroke.
 *
 * Setters whose option only exists on one platform are simply
 * ignored on the other — no error, no warning. The pattern lets
 * cross-platform Capacitor apps share a single options instance and
 * still pick up everything each native SDK offers.
 */
export class BugseeLaunchOptions {
    private $options = new Map<string, unknown>();
    private $localOptions = new Map<string, unknown>();

    constructor() {
        this.$setDefaults();
    }

    protected $setDefaults(): void {
        this.$options.clear();

        this.captureLogs = true;
        this.captureNetwork = true;
        this.captureScreenshot = true;
        this.captureVideo = true;
        this.detectAndReportCrash = true;
        this.duration = 60;
        this.reportingDefaultBugPriority = Severity.VeryLow;
        this.reportingDefaultCrashPriority = Severity.Blocker;
        this.reportingTriggerByShake = false;
        this.reportingUIPrioritySelectorEnabled = false;
        this.wifiOnlyUpload = false;

        this.maxNetworkBodySize = DEFAULT_NETWORK_BODY_SIZE_LIMIT;
    }

    protected $set(key: string, val: unknown): void {
        if (val === undefined) {
            this.$options.delete(key);
        } else {
            this.$options.set(key, val);
        }
    }

    protected $get(key: string): unknown {
        return this.$options.get(key);
    }

    private $serialize(includeLocal?: boolean): Record<string, unknown> {
        const result = includeLocal ? this.$serializeLocal() : ({} as Record<string, unknown>);
        this.$options.forEach((v, k) => {
            result[k] = v;
        });
        return result;
    }

    private $serializeLocal(): Record<string, unknown> {
        const result = {} as Record<string, unknown>;
        this.$localOptions.forEach((v, k) => {
            result[k] = v;
        });
        return result;
    }

    public static seraializeLocal(options: BugseeLaunchOptions): Record<string, any> {
        return options.$serializeLocal();
    }

    public static serialize(
        launchOptions?: MaybeNil<BugseeLaunchOptions | Record<string, unknown>>,
        includeLocal?: boolean
    ): Record<string, unknown> {
        const serializedOptions: Record<string, unknown> =
            launchOptions instanceof BugseeLaunchOptions
                ? launchOptions.$serialize(includeLocal)
                : { ...(launchOptions || {}) };

        const wrapperVersion = getWrapperVersion();

        // wrapper_info is the 6.x mechanism still used by iOS Bugsee
        // 6.x. Android 7.x ignores it (the BugseeWrapper contract
        // provides equivalent metadata natively).
        serializedOptions.wrapper_info = {
            type: "capacitor",
            ...wrapperVersion,
            runtime: {
                version: getRuntimeVersion(),
            },
        };
        serializedOptions.buildUUID = getBuildId();

        return serializedOptions;
    }

    /**
     * Adds a custom option to the set. Useful for forwarding 7.x
     * keys that this class does not yet expose as a typed setter.
     */
    setCustomOption(key: string, val: unknown): void {
        this.$options.set(key, val);
    }

    // ------------------------------------------------------------------
    // JS-only options (never sent to native)
    // ------------------------------------------------------------------

    /** When true, wraps unhandled promise rejections as Bugsee exceptions. */
    get handleRejections(): boolean {
        return this.$localOptions.get("handleRejections") as boolean;
    }
    set handleRejections(val: boolean) {
        this.$localOptions.set("handleRejections", val);
    }

    /**
     * Maximum body size (in bytes) the JS network handler retains for
     * each XHR/fetch event. Also propagated natively as
     * `com.bugsee.option.capture.network.body-size-limit`.
     */
    get maxNetworkBodySize(): number {
        return this.$localOptions.get("maxNetworkBodySize") as number;
    }
    set maxNetworkBodySize(val: number) {
        const clamped = Math.max(val, 0);
        this.$localOptions.set("maxNetworkBodySize", clamped);
        this.$set("com.bugsee.option.capture.network.body-size-limit", clamped);
    }

    // ------------------------------------------------------------------
    // Capture
    //
    // Every key, type, and (where the SDK exposes one) default value
    // here is verified against the authoritative
    // `library/src/main/java/com/bugsee/library/contracts/options/Options.java`.
    // ------------------------------------------------------------------

    /** Capture breadcrumbs (auto-recorded contextual events). */
    get captureBreadcrumbs(): boolean { return this.$get("com.bugsee.option.capture.breadcrumbs") as boolean; }
    set captureBreadcrumbs(v: boolean) { this.$set("com.bugsee.option.capture.breadcrumbs", v); }

    /** Capture additional `extras` map alongside each breadcrumb. */
    get captureBreadcrumbsExtras(): boolean { return this.$get("com.bugsee.option.capture.breadcrumbs.extras") as boolean; }
    set captureBreadcrumbsExtras(v: boolean) { this.$set("com.bugsee.option.capture.breadcrumbs.extras", v); }

    /** Capture Logcat / `console.log` output. */
    get captureLogs(): boolean { return this.$get("com.bugsee.option.capture.logs") as boolean; }
    set captureLogs(v: boolean) { this.$set("com.bugsee.option.capture.logs", v); }

    /** Minimum log level captured by the log subsystem. */
    get captureLogsLevel(): LogLevel { return this.$get("com.bugsee.option.capture.logs.level") as LogLevel; }
    set captureLogsLevel(v: LogLevel) { this.$set("com.bugsee.option.capture.logs.level", v); }

    /** Capture logs from every available source (Logcat, system, …) instead of just the app's. */
    get captureLogsUseAllSources(): boolean { return this.$get("com.bugsee.option.capture.logs.allsources") as boolean; }
    set captureLogsUseAllSources(v: boolean) { this.$set("com.bugsee.option.capture.logs.allsources", v); }

    /** Capture HTTP / WebSocket events. */
    get captureNetwork(): boolean { return this.$get("com.bugsee.option.capture.network") as boolean; }
    set captureNetwork(v: boolean) { this.$set("com.bugsee.option.capture.network", v); }

    /** Per-event request/response body byte budget. */
    get captureNetworkBodySizeLimit(): number { return this.$get("com.bugsee.option.capture.network.body-size-limit") as number; }
    set captureNetworkBodySizeLimit(v: number) { this.$set("com.bugsee.option.capture.network.body-size-limit", v); }

    /** Capture body even when no Content-Type header is present. */
    get captureNetworkBodyWithoutType(): boolean { return this.$get("com.bugsee.option.capture.network.body-without-type") as boolean; }
    set captureNetworkBodyWithoutType(v: boolean) { this.$set("com.bugsee.option.capture.network.body-without-type", v); }

    /** Run the SDK's built-in URL/header/body sanitiser before storage. */
    get captureNetworkUseDefaultSanitizer(): boolean { return this.$get("com.bugsee.option.capture.network.default-sanitizer") as boolean; }
    set captureNetworkUseDefaultSanitizer(v: boolean) { this.$set("com.bugsee.option.capture.network.default-sanitizer", v); }

    /** Attach a screenshot to each report. */
    get captureScreenshot(): boolean { return this.$get("com.bugsee.option.capture.screenshot") as boolean; }
    set captureScreenshot(v: boolean) { this.$set("com.bugsee.option.capture.screenshot", v); }

    /** Capture a video recording for each report. */
    get captureVideo(): boolean { return this.$get("com.bugsee.option.capture.video") as boolean; }
    set captureVideo(v: boolean) { this.$set("com.bugsee.option.capture.video", v); }

    /**
     * Target video frame rate. Accepts either a {@link FrameRate} ordinal
     * or a raw fps value — the SDK option parser handles both.
     */
    get captureVideoFrameRate(): number { return this.$get("com.bugsee.option.capture.video.frame-rate") as number; }
    set captureVideoFrameRate(v: number) { this.$set("com.bugsee.option.capture.video.frame-rate", v); }

    /** Video capture mode (Android-only in 7.x). */
    get captureVideoMode(): VideoMode { return this.$get("com.bugsee.option.capture.video.mode") as VideoMode; }
    set captureVideoMode(v: VideoMode) { this.$set("com.bugsee.option.capture.video.mode", v); }

    /** Video quality preset (Android-only in 7.x). */
    get captureVideoQuality(): VideoQuality { return this.$get("com.bugsee.option.capture.video.quality") as VideoQuality; }
    set captureVideoQuality(v: VideoQuality) { this.$set("com.bugsee.option.capture.video.quality", v); }

    /** Multiplier applied to recorded video resolution. */
    get captureVideoScale(): number { return this.$get("com.bugsee.option.capture.video.scale") as number; }
    set captureVideoScale(v: number) { this.$set("com.bugsee.option.capture.video.scale", v); }

    /** Special-case scrolling capture for VideoMode.V1 only. */
    get captureVideoSecureScrolling(): boolean { return this.$get("com.bugsee.option.capture.video.secure-scrolling") as boolean; }
    set captureVideoSecureScrolling(v: boolean) { this.$set("com.bugsee.option.capture.video.secure-scrolling", v); }

    /** Use the SDK's built-in muxer instead of the platform `MediaMuxer`. */
    get captureVideoUsingCustomMuxer(): boolean { return this.$get("com.bugsee.option.capture.video.custom-muxer") as boolean; }
    set captureVideoUsingCustomMuxer(v: boolean) { this.$set("com.bugsee.option.capture.video.custom-muxer", v); }

    /** Capture the view hierarchy alongside each report. */
    get captureViewHierarchy(): boolean { return this.$get("com.bugsee.option.capture.view-hierarchy") as boolean; }
    set captureViewHierarchy(v: boolean) { this.$set("com.bugsee.option.capture.view-hierarchy", v); }

    // ------------------------------------------------------------------
    // Config
    // ------------------------------------------------------------------

    /** Maximum capture duration kept in the video ring buffer (seconds). */
    get duration(): number { return this.$get("com.bugsee.option.config.duration") as number; }
    set duration(v: number) { this.$set("com.bugsee.option.config.duration", v); }

    /** ReportHandler callback timeout (milliseconds). */
    get reportHandlerCallbackTimeout(): number { return this.$get("com.bugsee.option.config.report-handler-callback-timeout") as number; }
    set reportHandlerCallbackTimeout(v: number) { this.$set("com.bugsee.option.config.report-handler-callback-timeout", v); }

    /** Process reports in-process instead of via JobScheduler. */
    get reportProcessingInProcess(): boolean { return this.$get("com.bugsee.option.config.report-processing-in-process") as boolean; }
    set reportProcessingInProcess(v: boolean) { this.$set("com.bugsee.option.config.report-processing-in-process", v); }

    /** Restrict report uploads to Wi-Fi networks. */
    get wifiOnlyUpload(): boolean { return this.$get("com.bugsee.option.config.wifi-only-upload") as boolean; }
    set wifiOnlyUpload(v: boolean) { this.$set("com.bugsee.option.config.wifi-only-upload", v); }

    // ------------------------------------------------------------------
    // Detection
    // ------------------------------------------------------------------

    /** Detect and report APM transaction anomalies (z-score outliers). */
    get detectAndReportAnomaly(): boolean { return this.$get("com.bugsee.option.detect.anomaly") as boolean; }
    set detectAndReportAnomaly(v: boolean) { this.$set("com.bugsee.option.detect.anomaly", v); }

    /** Detect and report Java/Kotlin (Android) and Obj-C (iOS) crashes. */
    get detectAndReportCrash(): boolean { return this.$get("com.bugsee.option.detect.crash") as boolean; }
    set detectAndReportCrash(v: boolean) { this.$set("com.bugsee.option.detect.crash", v); }

    /** Detect crashes that happen before {@code launch()} completes. */
    get detectAndReportEarlyCrash(): boolean { return this.$get("com.bugsee.option.detect.early-crash") as boolean; }
    set detectAndReportEarlyCrash(v: boolean) { this.$set("com.bugsee.option.detect.early-crash", v); }

    /** Detect and report abnormal exits (master toggle for the family below). */
    get detectAndReportExit(): boolean { return this.$get("com.bugsee.option.detect.exit") as boolean; }
    set detectAndReportExit(v: boolean) { this.$set("com.bugsee.option.detect.exit", v); }

    get detectAndReportExitDependencyDied(): boolean { return this.$get("com.bugsee.option.detect.exit.dependency_died") as boolean; }
    set detectAndReportExitDependencyDied(v: boolean) { this.$set("com.bugsee.option.detect.exit.dependency_died", v); }

    get detectAndReportExitExcessiveResourceUsage(): boolean { return this.$get("com.bugsee.option.detect.exit.excessive_resource_usage") as boolean; }
    set detectAndReportExitExcessiveResourceUsage(v: boolean) { this.$set("com.bugsee.option.detect.exit.excessive_resource_usage", v); }

    get detectAndReportExitLowMemory(): boolean { return this.$get("com.bugsee.option.detect.exit.low_memory") as boolean; }
    set detectAndReportExitLowMemory(v: boolean) { this.$set("com.bugsee.option.detect.exit.low_memory", v); }

    get detectAndReportExitNotResponding(): boolean { return this.$get("com.bugsee.option.detect.exit.not_responding") as boolean; }
    set detectAndReportExitNotResponding(v: boolean) { this.$set("com.bugsee.option.detect.exit.not_responding", v); }

    get detectAndReportExitOther(): boolean { return this.$get("com.bugsee.option.detect.exit.other") as boolean; }
    set detectAndReportExitOther(v: boolean) { this.$set("com.bugsee.option.detect.exit.other", v); }

    get detectAndReportExitPackageStateChanged(): boolean { return this.$get("com.bugsee.option.detect.exit.package_state_changed") as boolean; }
    set detectAndReportExitPackageStateChanged(v: boolean) { this.$set("com.bugsee.option.detect.exit.package_state_changed", v); }

    get detectAndReportExitPackageUpdated(): boolean { return this.$get("com.bugsee.option.detect.exit.package_updated") as boolean; }
    set detectAndReportExitPackageUpdated(v: boolean) { this.$set("com.bugsee.option.detect.exit.package_updated", v); }

    get detectAndReportExitPermissionChanged(): boolean { return this.$get("com.bugsee.option.detect.exit.permission_changed") as boolean; }
    set detectAndReportExitPermissionChanged(v: boolean) { this.$set("com.bugsee.option.detect.exit.permission_changed", v); }

    get detectAndReportExitUnknown(): boolean { return this.$get("com.bugsee.option.detect.exit.unknown") as boolean; }
    set detectAndReportExitUnknown(v: boolean) { this.$set("com.bugsee.option.detect.exit.unknown", v); }

    get detectAndReportExitUserRequested(): boolean { return this.$get("com.bugsee.option.detect.exit.user_requested") as boolean; }
    set detectAndReportExitUserRequested(v: boolean) { this.$set("com.bugsee.option.detect.exit.user_requested", v); }

    get detectAndReportExitUserWasStopped(): boolean { return this.$get("com.bugsee.option.detect.exit.user_was_stopped") as boolean; }
    set detectAndReportExitUserWasStopped(v: boolean) { this.$set("com.bugsee.option.detect.exit.user_was_stopped", v); }

    /** Detect and report ANR / hang. (Android-only in 7.x.) */
    get detectAndReportHang(): boolean { return this.$get("com.bugsee.option.detect.hang") as boolean; }
    set detectAndReportHang(v: boolean) { this.$set("com.bugsee.option.detect.hang", v); }

    /** Hang threshold (ms) for the "fair" severity bucket. */
    get detectAndReportHangFairLevel(): number { return this.$get("com.bugsee.option.detect.hang.level.fair") as number; }
    set detectAndReportHangFairLevel(v: number) { this.$set("com.bugsee.option.detect.hang.level.fair", v); }

    /** Hang threshold (ms) for the "medium" severity bucket. */
    get detectAndReportHangMediumLevel(): number { return this.$get("com.bugsee.option.detect.hang.level.medium") as number; }
    set detectAndReportHangMediumLevel(v: number) { this.$set("com.bugsee.option.detect.hang.level.medium", v); }

    /** Hang threshold (ms) for the "severe" severity bucket. */
    get detectAndReportHangSevereLevel(): number { return this.$get("com.bugsee.option.detect.hang.level.severe") as number; }
    set detectAndReportHangSevereLevel(v: number) { this.$set("com.bugsee.option.detect.hang.level.severe", v); }

    /** Detect and report HTTP-error responses (4xx/5xx) as standalone issues. */
    get detectAndReportHttpErrors(): boolean { return this.$get("com.bugsee.option.detect.http-errors") as boolean; }
    set detectAndReportHttpErrors(v: boolean) { this.$set("com.bugsee.option.detect.http-errors", v); }

    /** Detect and report main-thread misuse (DB / I/O / network on UI thread). */
    get detectAndReportMainThreadMisuse(): boolean { return this.$get("com.bugsee.option.detect.main_thread_misuse") as boolean; }
    set detectAndReportMainThreadMisuse(v: boolean) { this.$set("com.bugsee.option.detect.main_thread_misuse", v); }

    // ------------------------------------------------------------------
    // Performance monitoring
    // ------------------------------------------------------------------

    /** Adaptively tune APM transaction sampling based on observed traffic. */
    get performanceAdaptiveSampling(): boolean { return this.$get("com.bugsee.option.performance.adaptive-sampling") as boolean; }
    set performanceAdaptiveSampling(v: boolean) { this.$set("com.bugsee.option.performance.adaptive-sampling", v); }

    /** Master toggle for the Performance / APM subsystem. */
    get performanceMonitoring(): boolean { return this.$get("com.bugsee.option.performance.enabled") as boolean; }
    set performanceMonitoring(v: boolean) { this.$set("com.bugsee.option.performance.enabled", v); }

    /** Probability (0.0..1.0) that a given transaction will be sampled. */
    get performanceSampleRate(): number { return this.$get("com.bugsee.option.performance.sample-rate") as number; }
    set performanceSampleRate(v: number) { this.$set("com.bugsee.option.performance.sample-rate", v); }

    /** Performance-data upload-mode key (SDK-defined string). */
    get performanceUploadMode(): string { return this.$get("com.bugsee.option.performance.upload-mode") as string; }
    set performanceUploadMode(v: string) { this.$set("com.bugsee.option.performance.upload-mode", v); }

    // ------------------------------------------------------------------
    // Reporting defaults
    // ------------------------------------------------------------------

    /** Default severity for manual ("bug") reports. */
    get reportingDefaultBugPriority(): Severity { return this.$get("com.bugsee.option.reporting.defaults.bug-priority") as Severity; }
    set reportingDefaultBugPriority(v: Severity) { this.$set("com.bugsee.option.reporting.defaults.bug-priority", v); }

    /** Default severity for crash reports. */
    get reportingDefaultCrashPriority(): Severity { return this.$get("com.bugsee.option.reporting.defaults.crash-priority") as Severity; }
    set reportingDefaultCrashPriority(v: Severity) { this.$set("com.bugsee.option.reporting.defaults.crash-priority", v); }

    /** Default severity for non-crash error reports. */
    get reportingDefaultErrorPriority(): Severity { return this.$get("com.bugsee.option.reporting.defaults.error-priority") as Severity; }
    set reportingDefaultErrorPriority(v: Severity) { this.$set("com.bugsee.option.reporting.defaults.error-priority", v); }

    // ------------------------------------------------------------------
    // Reporting triggers
    // ------------------------------------------------------------------

    /** Allow opening the bug-report UI from a custom Intent broadcast. */
    get reportingTriggerByBroadcast(): boolean { return this.$get("com.bugsee.option.reporting.triggers.broadcast") as boolean; }
    set reportingTriggerByBroadcast(v: boolean) { this.$set("com.bugsee.option.reporting.triggers.broadcast", v); }

    /** Show a notification-bar trigger to open the bug-report UI. (Android-only in 7.x.) */
    get reportingTriggerByNotification(): boolean { return this.$get("com.bugsee.option.reporting.triggers.notification-bar") as boolean; }
    set reportingTriggerByNotification(v: boolean) { this.$set("com.bugsee.option.reporting.triggers.notification-bar", v); }

    /** Use a screenshot key/gesture to bring up the bug-report UI. */
    get reportingTriggerByScreenshot(): boolean { return this.$get("com.bugsee.option.reporting.triggers.screenshot") as boolean; }
    set reportingTriggerByScreenshot(v: boolean) { this.$set("com.bugsee.option.reporting.triggers.screenshot", v); }

    /** Use the shake gesture to bring up the bug-report UI. */
    get reportingTriggerByShake(): boolean { return this.$get("com.bugsee.option.reporting.triggers.shake") as boolean; }
    set reportingTriggerByShake(v: boolean) { this.$set("com.bugsee.option.reporting.triggers.shake", v); }

    // ------------------------------------------------------------------
    // Reporting UI
    // ------------------------------------------------------------------

    /** Require the user to fill in the description field before submitting. */
    get reportingUIDescriptionRequired(): boolean { return this.$get("com.bugsee.option.reporting.ui.description-required") as boolean; }
    set reportingUIDescriptionRequired(v: boolean) { this.$set("com.bugsee.option.reporting.ui.description-required", v); }

    /** Require the user to fill in the email field before submitting. */
    get reportingUIEmailRequired(): boolean { return this.$get("com.bugsee.option.reporting.ui.email-required") as boolean; }
    set reportingUIEmailRequired(v: boolean) { this.$set("com.bugsee.option.reporting.ui.email-required", v); }

    /** Show a labels picker in the report UI. */
    get reportingUILabelsEnabled(): boolean { return this.$get("com.bugsee.option.reporting.ui.labels-enabled") as boolean; }
    set reportingUILabelsEnabled(v: boolean) { this.$set("com.bugsee.option.reporting.ui.labels-enabled", v); }

    /** Require the user to pick at least one label. */
    get reportingUILabelsRequired(): boolean { return this.$get("com.bugsee.option.reporting.ui.labels-required") as boolean; }
    set reportingUILabelsRequired(v: boolean) { this.$set("com.bugsee.option.reporting.ui.labels-required", v); }

    /** Show the priority selector in the report UI. */
    get reportingUIPrioritySelectorEnabled(): boolean { return this.$get("com.bugsee.option.reporting.ui.priority-selector-enabled") as boolean; }
    set reportingUIPrioritySelectorEnabled(v: boolean) { this.$set("com.bugsee.option.reporting.ui.priority-selector-enabled", v); }

    /** Require the user to fill in the summary field before submitting. */
    get reportingUISummaryRequired(): boolean { return this.$get("com.bugsee.option.reporting.ui.summary-required") as boolean; }
    set reportingUISummaryRequired(v: boolean) { this.$set("com.bugsee.option.reporting.ui.summary-required", v); }

    // ------------------------------------------------------------------
    // iOS-only options that have no canonical 7.x key yet. Kept under
    // their legacy 6.x names so the iOS bridge can pass them through
    // unchanged. Android silently drops these keys (they are not in
    // `com.bugsee.library.contracts.options.Options`).
    // ------------------------------------------------------------------

    /** iOS-only: enable kill detection (experimental). */
    get killDetection(): boolean { return this.$get("BugseeKillDetectionKey") as boolean; }
    set killDetection(v: boolean) { this.$set("BugseeKillDetectionKey", v); }

    /** iOS-only: monitor Bluetooth status. */
    get monitorBluetoothStatus(): boolean { return this.$get("MonitorBluetoothStatus") as boolean; }
    set monitorBluetoothStatus(v: boolean) { this.$set("MonitorBluetoothStatus", v); }

    /** iOS-only: monitor available disk space. */
    get monitorDiskSpace(): boolean { return this.$get("MonitorDiskSpace") as boolean; }
    set monitorDiskSpace(v: boolean) { this.$set("MonitorDiskSpace", v); }

    /** iOS-only: capture videos played via AVPlayerLayer. */
    get captureAVPlayer(): boolean { return this.$get("CaptureAVPlayer") as boolean; }
    set captureAVPlayer(v: boolean) { this.$set("CaptureAVPlayer", v); }
}

export function createDefaultOptions(): BugseeLaunchOptions {
    return new BugseeLaunchOptions();
}
