import { Severity, VideoMode, VideoQuality, MaybeNil } from "./common/types";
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
        this.reportingDefaultBugPriority = Severity.Low;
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
    // ------------------------------------------------------------------

    /** Capture Logcat / `console.log` output. */
    get captureLogs(): boolean { return this.$get("com.bugsee.option.capture.logs") as boolean; }
    set captureLogs(v: boolean) { this.$set("com.bugsee.option.capture.logs", v); }

    /** Capture HTTP / WebSocket events. */
    get captureNetwork(): boolean { return this.$get("com.bugsee.option.capture.network") as boolean; }
    set captureNetwork(v: boolean) { this.$set("com.bugsee.option.capture.network", v); }

    /** Attach a screenshot to each report. */
    get captureScreenshot(): boolean { return this.$get("com.bugsee.option.capture.screenshot") as boolean; }
    set captureScreenshot(v: boolean) { this.$set("com.bugsee.option.capture.screenshot", v); }

    /** Capture a video recording for each report. */
    get captureVideo(): boolean { return this.$get("com.bugsee.option.capture.video") as boolean; }
    set captureVideo(v: boolean) { this.$set("com.bugsee.option.capture.video", v); }

    /** Target frame rate for the captured video. */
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

    /** Capture the view hierarchy alongside each report. */
    get captureViewHierarchy(): boolean { return this.$get("com.bugsee.option.capture.view-hierarchy") as boolean; }
    set captureViewHierarchy(v: boolean) { this.$set("com.bugsee.option.capture.view-hierarchy", v); }

    // ------------------------------------------------------------------
    // Config
    // ------------------------------------------------------------------

    /** Maximum capture duration kept in the video ring buffer (seconds). */
    get duration(): number { return this.$get("com.bugsee.option.config.duration") as number; }
    set duration(v: number) { this.$set("com.bugsee.option.config.duration", v); }

    /** Restrict report uploads to Wi-Fi networks. */
    get wifiOnlyUpload(): boolean { return this.$get("com.bugsee.option.config.wifi-only-upload") as boolean; }
    set wifiOnlyUpload(v: boolean) { this.$set("com.bugsee.option.config.wifi-only-upload", v); }

    // ------------------------------------------------------------------
    // Detection
    // ------------------------------------------------------------------

    /** Detect and report Java/Kotlin (Android) and Obj-C (iOS) crashes. */
    get detectAndReportCrash(): boolean { return this.$get("com.bugsee.option.detect.crash") as boolean; }
    set detectAndReportCrash(v: boolean) { this.$set("com.bugsee.option.detect.crash", v); }

    /** Detect and report ANR / hang. (Android-only in 7.x.) */
    get detectAndReportHang(): boolean { return this.$get("com.bugsee.option.detect.hang") as boolean; }
    set detectAndReportHang(v: boolean) { this.$set("com.bugsee.option.detect.hang", v); }

    // ------------------------------------------------------------------
    // Reporting defaults
    // ------------------------------------------------------------------

    /** Default severity for manual ("bug") reports. */
    get reportingDefaultBugPriority(): Severity { return this.$get("com.bugsee.option.reporting.defaults.bug-priority") as Severity; }
    set reportingDefaultBugPriority(v: Severity) { this.$set("com.bugsee.option.reporting.defaults.bug-priority", v); }

    /** Default severity for crash reports. */
    get reportingDefaultCrashPriority(): Severity { return this.$get("com.bugsee.option.reporting.defaults.crash-priority") as Severity; }
    set reportingDefaultCrashPriority(v: Severity) { this.$set("com.bugsee.option.reporting.defaults.crash-priority", v); }

    // ------------------------------------------------------------------
    // Reporting triggers
    // ------------------------------------------------------------------

    /** Use the shake gesture to bring up the bug-report UI. */
    get reportingTriggerByShake(): boolean { return this.$get("com.bugsee.option.reporting.triggers.shake") as boolean; }
    set reportingTriggerByShake(v: boolean) { this.$set("com.bugsee.option.reporting.triggers.shake", v); }

    /** Use a screenshot key/gesture to bring up the bug-report UI. */
    get reportingTriggerByScreenshot(): boolean { return this.$get("com.bugsee.option.reporting.triggers.screenshot") as boolean; }
    set reportingTriggerByScreenshot(v: boolean) { this.$set("com.bugsee.option.reporting.triggers.screenshot", v); }

    /** Show a notification-bar trigger to open the bug-report UI. (Android-only in 7.x.) */
    get reportingTriggerByNotification(): boolean { return this.$get("com.bugsee.option.reporting.triggers.notification-bar") as boolean; }
    set reportingTriggerByNotification(v: boolean) { this.$set("com.bugsee.option.reporting.triggers.notification-bar", v); }

    // ------------------------------------------------------------------
    // Reporting UI
    // ------------------------------------------------------------------

    /** Require the user to fill in the description field before submitting. */
    get reportingUIDescriptionRequired(): boolean { return this.$get("com.bugsee.option.reporting.ui.description-required") as boolean; }
    set reportingUIDescriptionRequired(v: boolean) { this.$set("com.bugsee.option.reporting.ui.description-required", v); }

    /** Require the user to fill in the email field before submitting. */
    get reportingUIEmailRequired(): boolean { return this.$get("com.bugsee.option.reporting.ui.email-required") as boolean; }
    set reportingUIEmailRequired(v: boolean) { this.$set("com.bugsee.option.reporting.ui.email-required", v); }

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
