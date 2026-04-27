import { FrameRate, Severity, VideoMode, VideoQuality, MaybeNil } from "./common/types";
import { getRuntimeVersion } from "./common/utils";
import { DEFAULT_NETWORK_BODY_SIZE_LIMIT } from "./network/constants";
import { getBuildId, getWrapperVersion } from "./version";

declare var device: any;

/**
 * Base launch options class that contains generic logic
 */
export abstract class BugseeLaunchOptions {
    private $options = new Map<string, unknown>();
    private $localOptions = new Map<string, unknown>();

    constructor() {
        this.$setDefaults();
    }

    /**
     * @protected
     */
    protected $setDefaults(): void {
        this.$options.clear();
    }

    /**
     * @protected
     */
    protected $set(key: string, val: unknown): void {
        const opts = this.$options;
        if (val === undefined) {
            if (opts.has(key)) {
                opts.delete(key);
            }
        } else {
            opts.set(key, val);
        }
    }

    /**
     * @protected
     */
    protected $get(key: string): unknown {
        return this.$options.get(key);
    }

    /**
     * @inner
     */
    private $serialize(includeLocal?: boolean): Record<string, unknown> {
        const result = includeLocal ? this.$serializeLocal() : ({} as Record<string, unknown>);
        this.$options.forEach((v, k) => {
            result[k] = v;
        });
        return result;
    }

    /**
     * @inner
     */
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

        serializedOptions.wrapper_info = {
            type: "cordova",
            ...wrapperVersion,
            runtime: {
                version: getRuntimeVersion(),
            },
        };
        serializedOptions.buildUUID = getBuildId();

        return serializedOptions;
    }

    /**
     * Adds custom option to the set
     * @public
     * @param key {String}
     * @param val {*}
     */
    setCustomOption(key: string, val: unknown): void {
        this.$options.set(key, val);
    }

    get handleRejections(): boolean {
        return this.$localOptions.get("handleRejections") as boolean;
    }

    set handleRejections(val: boolean) {
        this.$localOptions.set("handleRejections", val);
    }

    get maxNetworkBodySize(): number {
        return this.$localOptions.get("maxNetworkBodySize") as number;
    }

    set maxNetworkBodySize(val: number) {
        this.$localOptions.set("maxNetworkBodySize", Math.max(val, 0));
        this.$set("bodySizeLimit", Math.max(val, 0));
    }

    /**
     * Use shake gesture to bring up the built-in the bug reporting UI
     */
    get shakeToReport(): boolean {
        return this.$get("ShakeToReport") as boolean;
    }

    /**
     * Use shake gesture to bring up the built-in the bug reporting UI
     */
    set shakeToReport(val: boolean) {
        this.$set("ShakeToReport", val);
    }

    get crashReport(): boolean {
        return this.$get("CrashReport") as boolean;
    }

    set crashReport(val: boolean) {
        this.$set("CrashReport", val);
    }

    get maxRecordingTime(): number {
        return this.$get("MaxRecordingTime") as number;
    }

    set maxRecordingTime(val: number) {
        this.$set("MaxRecordingTime", val);
    }

    get videoEnabled(): boolean {
        return this.$get("VideoEnabled") as boolean;
    }

    set videoEnabled(val: boolean) {
        this.$set("VideoEnabled", val);
    }

    get screenshotEnabled(): boolean {
        return this.$get("ScreenshotEnabled") as boolean;
    }

    set screenshotEnabled(val: boolean) {
        this.$set("ScreenshotEnabled", val);
    }

    get captureLogs(): boolean {
        return this.$get("CaptureLogs") as boolean;
    }

    set captureLogs(val: boolean) {
        this.$set("CaptureLogs", val);
    }

    get monitorNetwork(): boolean {
        return this.$get("MonitorNetwork") as boolean;
    }

    set monitorNetwork(val: boolean) {
        this.$set("MonitorNetwork", val);
        // this is set to true as in iOS we store values
        // in both variants (in BugseeOptions and as
        // raw dictionary)
        this.$set("monitorNetwork", val);
    }

    get wifiOnlyUpload(): boolean {
        return this.$get("WifiOnlyUpload") as boolean;
    }

    set wifiOnlyUpload(val: boolean) {
        this.$set("WifiOnlyUpload", val);
    }

    get maxDataSize(): number {
        return this.$get("MaxDataSize") as number;
    }

    set maxDataSize(val: number) {
        this.$set("MaxDataSize", val);
    }

    get reportPrioritySelector(): boolean {
        return this.$get("BugseeReportPrioritySelector") as boolean;
    }

    set reportPrioritySelector(val: boolean) {
        this.$set("BugseeReportPrioritySelector", val);
    }

    get defaultCrashPriority(): Severity {
        return this.$get("BugseeDefaultCrashPriority") as Severity;
    }

    set defaultCrashPriority(val: Severity) {
        this.$set("BugseeDefaultCrashPriority", val);
    }

    get defaultBugPriority(): Severity {
        return this.$get("BugseeDefaultBugPriority") as Severity;
    }

    set defaultBugPriority(val: Severity) {
        this.$set("BugseeDefaultBugPriority", val);
    }

    get frameRate(): number {
        return this.$get("FrameRate") as number;
    }

    set frameRate(val: number) {
        this.$set("FrameRate", val);
    }

    get minFrameRate(): number {
        return this.$get("MinFrameRate") as number;
    }

    set minFrameRate(val: number) {
        this.$set("MinFrameRate", val);
    }

    get maxFrameRate(): number {
        return this.$get("MaxFrameRate") as number;
    }

    set maxFrameRate(val: number) {
        this.$set("MaxFrameRate", val);
    }

    get captureDeviceAndNetworkNames(): boolean {
        return this.$get("CaptureDeviceAndNetworkNames") as boolean;
    }

    set captureDeviceAndNetworkNames(val: boolean) {
        this.$set("CaptureDeviceAndNetworkNames", val);
    }

    get reportSummaryRequired(): boolean {
        return this.$get("ReportSummaryRequired") as boolean;
    }

    set reportSummaryRequired(val: boolean) {
        this.$set("ReportSummaryRequired", val);
    }

    get reportDescriptionRequired(): boolean {
        return this.$get("ReportDescriptionRequired") as boolean;
    }

    set reportDescriptionRequired(val: boolean) {
        this.$set("ReportDescriptionRequired", val);
    }

    get reportEmailRequired(): boolean {
        return this.$get("ReportEmailRequired") as boolean;
    }

    set reportEmailRequired(val: boolean) {
        this.$set("ReportEmailRequired", val);
    }
}

/**
 * Class that holds all the available options used to launch Bugsee with on Android device
 */
export class AndroidLaunchOptions extends BugseeLaunchOptions {
    protected override $setDefaults(): void {
        super.$setDefaults();

        this.captureDeviceAndNetworkNames = false;
        this.captureLogs = true;
        this.crashReport = true;
        this.defaultBugPriority = Severity.Low;
        this.defaultCrashPriority = Severity.Blocker;
        this.maxRecordingTime = 60;
        this.monitorNetwork = true;
        this.reportPrioritySelector = false;
        this.shakeToReport = false;
        this.videoEnabled = true;
        this.frameRate = FrameRate.High;
        this.minFrameRate = 1;
        this.maxFrameRate = 30;
        this.screenshotEnabled = true;
        this.wifiOnlyUpload = false;
        this.maxDataSize = 50;
        this.notificationBarTrigger = true;
        this.serviceMode = false;
        this.videoMode = VideoMode.V3;
        this.videoQuality = VideoQuality.Default;
        this.fallbackVideoMode = VideoMode.V1;
        this.handleAnr = false;
        this.maxNetworkBodySize = DEFAULT_NETWORK_BODY_SIZE_LIMIT;
    }

    get notificationBarTrigger(): boolean {
        return this.$get("NotificationBarTrigger") as boolean;
    }

    set notificationBarTrigger(val: boolean) {
        this.$set("NotificationBarTrigger", val);
    }

    get serviceMode(): boolean {
        return this.$get("ServiceMode") as boolean;
    }

    set serviceMode(val: boolean) {
        this.$set("ServiceMode", val);
    }

    get videoMode(): VideoMode {
        return this.$get("VideoMode") as VideoMode;
    }

    set videoMode(val: VideoMode) {
        this.$set("VideoMode", val);
    }

    get videoQuality(): VideoQuality {
        return this.$get("VideoQuality") as VideoQuality;
    }

    set videoQuality(val: VideoQuality) {
        this.$set("VideoQuality", val);
    }

    get fallbackVideoMode(): VideoMode {
        return this.$get("FallbackVideoMode") as VideoMode;
    }

    set fallbackVideoMode(val: VideoMode) {
        this.$set("FallbackVideoMode", val);
    }

    get handleAnr(): boolean {
        return this.$get("HandleAnr") as boolean;
    }

    set handleAnr(val: boolean) {
        this.$set("HandleAnr", val);
    }
}

/**
 * Class that holds all the available options used to launch Bugsee with on iOS device
 */
export class IOSLaunchOptions extends BugseeLaunchOptions {
    protected override $setDefaults(): void {
        super.$setDefaults();

        this.monitorDiskSpace = false;
        this.captureDeviceAndNetworkNames = false;
        this.captureLogs = true;
        this.crashReport = true;
        this.defaultBugPriority = Severity.Low;
        this.defaultCrashPriority = Severity.Blocker;
        this.killDetection = false;
        this.maxRecordingTime = 60;
        this.monitorNetwork = true;
        this.reportPrioritySelector = false;
        this.screenshotToReport = true;
        this.shakeToReport = false;
        // this.style = ???
        this.videoEnabled = true;
        this.frameRate = FrameRate.High;
        this.minFrameRate = 1;
        this.maxFrameRate = 30;
        this.screenshotEnabled = true;
        this.wifiOnlyUpload = false;
        this.maxDataSize = 50;
        this.videoScale = 1.0;
        this.monitorBluetoothStatus = false;
        this.maxNetworkBodySize = DEFAULT_NETWORK_BODY_SIZE_LIMIT;
        this.captureAVPlayer = false;
    }

    get monitorDiskSpace(): boolean {
        return this.$get("MonitorDiskSpace") as boolean;
    }

    set monitorDiskSpace(val: boolean) {
        this.$set("MonitorDiskSpace", val);
    }

    get screenshotToReport(): boolean {
        return this.$get("ScreenshotToReport") as boolean;
    }

    set screenshotToReport(val: boolean) {
        this.$set("ScreenshotToReport", val);
    }

    get killDetection(): boolean {
        return this.$get("BugseeKillDetectionKey") as boolean;
    }

    set killDetection(val: boolean) {
        this.$set("BugseeKillDetectionKey", val);
    }

    get videoScale(): number {
        return this.$get("VideoScale") as number;
    }

    set videoScale(val: number) {
        this.$set("VideoScale", val);
    }

    get monitorBluetoothStatus(): boolean {
        return this.$get("MonitorBluetoothStatus") as boolean;
    }

    set monitorBluetoothStatus(val: boolean) {
        this.$set("MonitorBluetoothStatus", val);
    }

    /**
     * When enabled, videos playing via AVPlayerLayer
     * will be captured on video. May incur additional
     * performance overhead
     */
    get captureAVPlayer(): boolean {
        return this.$get("CaptureAVPlayer") as boolean;
    }

    /**
     * When enabled, videos playing via AVPlayerLayer
     * will be captured on video. May incur additional
     * performance overhead
     */
    set captureAVPlayer(val: boolean) {
        this.$set("CaptureAVPlayer", val);
    }
}

class GenericLaunchOptions extends BugseeLaunchOptions {}

export function createDefaultOptions(): BugseeLaunchOptions {
    if (typeof device !== "undefined") {
        if (device.platform === "Android") {
            return new AndroidLaunchOptions();
        } else if (device.platform === "iOS") {
            return new IOSLaunchOptions();
        }
    }

    return new GenericLaunchOptions();
}
