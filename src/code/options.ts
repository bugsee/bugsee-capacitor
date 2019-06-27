import { GenericObjectMap, FrameRate } from "./common/types";

/**
 * Base launch options class that contains generic logic
 */
export class BugseeLaunchOptions {
    private $options: Map<string, any>;
    private $localOptions: Map<string, any>;

    constructor() {
        this.$options = new Map();
        this.$localOptions = new Map();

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
     * @param key {String}
     * @param val {*}
     */
    protected $set(key: string, val: any): void {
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
     *
     * @protected
     * @param key
     * @returns {*}
     */
    protected $get(key: string): any {
        return this.$options.get(key);
    }

    /**
     * @inner
     */
    $serialize(): GenericObjectMap {
        const result = <GenericObjectMap>{};

        this.$options.forEach((v, k) => {
            result[k] = v;
        });

        return result;
    }

    /**
     * @inner
     */
    $serializeLocal(): GenericObjectMap {
        const result = <GenericObjectMap>{};

        this.$localOptions.forEach((v, k) => {
            result[k] = v;
        });

        return result;
    }

    /**
     * Adds custom option to the set
     * @public
     * @param key {String}
     * @param val {*}
     */
    setCustomOption(key: string, val: any): void {
        this.$options.set(key, val);
    }

    get handleRejections(): boolean {
        return this.$localOptions.get("handleRejections");
    }
    set handleRejections(val: boolean) {
        this.$localOptions.set("handleRejections", val);
    }

    get maxNetworkBodySize(): number {
        return this.$localOptions.get("maxNetworkBodySize");
    }
    set maxNetworkBodySize(val: number) {
        this.$localOptions.set("maxNetworkBodySize", val);
    }

    /**
     * Use shake gesture to bring up the built-in the bug reporting UI
     * @type {boolean}
     */
    get shakeToReport(): boolean {
        return this.$get("ShakeToReport");
    }
    /**
     * Use shake gesture to bring up the built-in the bug reporting UI
     * @type {boolean}
     */
    set shakeToReport(val: boolean) {
        this.$set("ShakeToReport", val);
    }

    /**
     * @type {boolean}
     */
    get crashReport(): boolean {
        return this.$get("CrashReport");
    }

    /**
     * @type {boolean}
     * @param val
     */
    set crashReport(val: boolean) {
        this.$set("CrashReport", val);
    }

    /**
     * @type {number}
     */
    get maxRecordingTime(): boolean {
        return this.$get("MaxRecordingTime");
    }

    /**
     * @type {number}
     * @param val
     */
    set maxRecordingTime(val: boolean) {
        this.$set("MaxRecordingTime", val);
    }

    /**
     * @type {boolean}
     */
    get videoEnabled(): boolean {
        return this.$get("VideoEnabled");
    }

    /**
     * @type {boolean}
     * @param val
     */
    set videoEnabled(val: boolean) {
        this.$set("VideoEnabled", val);
    }

    /**
     * @type {boolean}
     */
    get screenshotEnabled(): boolean {
        return this.$get("ScreenshotEnabled");
    }

    /**
     * @type {boolean}
     * @param val
     */
    set screenshotEnabled(val: boolean) {
        this.$set("ScreenshotEnabled", val);
    }

    /**
     * @type {boolean}
     */
    get captureLogs(): boolean {
        return this.$get("CaptureLogs");
    }

    /**
     * @type {boolean}
     * @param val
     */
    set captureLogs(val: boolean) {
        this.$set("CaptureLogs", val);
    }

    /**
     * @type {boolean}
     */
    get monitorNetwork(): boolean {
        return this.$get("MonitorNetwork");
    }

    /**
     * @type {boolean}
     * @param val
     */
    set monitorNetwork(val: boolean) {
        this.$set("MonitorNetwork", val);
    }

    /**
     * @type {boolean}
     */
    get wifiOnlyUpload(): boolean {
        return this.$get("WifiOnlyUpload");
    }

    /**
     * @type {boolean}
     * @param val
     */
    set wifiOnlyUpload(val: boolean) {
        this.$set("WifiOnlyUpload", val);
    }

    /**
     * @type {number}
     */
    get maxDataSize(): number {
        return this.$get("MaxDataSize");
    }

    /**
     * @type {number}
     * @param val
     */
    set maxDataSize(val: number) {
        this.$set("MaxDataSize", val);
    }

    /**
     * @type {boolean}
     */
    get reportPrioritySelector(): boolean {
        return this.$get("BugseeReportPrioritySelector");
    }

    /**
     * @type {boolean}
     * @param val
     */
    set reportPrioritySelector(val: boolean) {
        this.$set("BugseeReportPrioritySelector", val);
    }

    /**
     * @type {Bugsee.Severity}
     */
    get defaultCrashPriority() {
        return this.$get("BugseeDefaultCrashPriority");
    }

    /**
     * @type {Bugsee.Severity}
     * @param val
     */
    set defaultCrashPriority(val) {
        this.$set("BugseeDefaultCrashPriority", val);
    }

    /**
     * @type {Bugsee.Severity}
     */
    get defaultBugPriority() {
        return this.$get("BugseeDefaultBugPriority");
    }

    /**
     * @type {Bugsee.Severity}
     * @param val
     */
    set defaultBugPriority(val) {
        this.$set("BugseeDefaultBugPriority", val);
    }

    /**
     * @type {Bugsee.FrameRate}
     */
    get frameRate(): FrameRate {
        return this.$get("FrameRate");
    }

    /**
     * @type {Bugsee.FrameRate}
     * @param val
     */
    set frameRate(val: FrameRate) {
        this.$set("FrameRate", val);
    }

    /**
     * @type boolean
     */
    get captureDeviceAndNetworkNames(): boolean {
        return this.$get("CaptureDeviceAndNetworkNames");
    }

    /**
     * @type {boolean}
     * @param val
     */
    set captureDeviceAndNetworkNames(val: boolean) {
        this.$set("CaptureDeviceAndNetworkNames", val);
    }
}

/**
 * Class that holds all the available options used to launch Bugsee with on Android device
 */
export class AndroidLaunchOptions extends BugseeLaunchOptions {
    /**
     *
     * @returns {boolean}
     */
    get useSdCard(): boolean {
        return this.$get("UseSdCard");
    }

    /**
     *
     * @param val {boolean}
     */
    set useSdCard(val: boolean) {
        this.$set("UseSdCard", val);
    }

    /**
     *
     * @returns {boolean}
     */
    get notificationBarTrigger(): boolean {
        return this.$get("NotificationBarTrigger");
    }

    /**
     *
     * @param val {boolean}
     */
    set notificationBarTrigger(val: boolean) {
        this.$set("NotificationBarTrigger", val);
    }

    /**
     *
     * @returns {boolean}
     */
    get extendedVideoMode(): boolean {
        return this.$get("ExtendedVideoMode");
    }

    /**
     *
     * @param val {boolean}
     */
    set extendedVideoMode(val: boolean) {
        this.$set("ExtendedVideoMode", val);
    }

    /**
     *
     * @returns {boolean}
     */
    get serviceMode(): boolean {
        return this.$get("ServiceMode");
    }

    /**
     *
     * @param val {boolean}
     */
    set serviceMode(val: boolean) {
        this.$set("ServiceMode", val);
    }
}

/**
 * Class that holds all the available options used to launch Bugsee with on iOS device
 */
export class IOSLaunchOptions extends BugseeLaunchOptions {
    /**
     * @type {boolean}
     */
    get screenshotToReport(): boolean {
        return this.$get("ScreenshotToReport");
    }

    /**
     * @type {boolean}
     * @param val
     */
    set screenshotToReport(val: boolean) {
        this.$set("ScreenshotToReport", val);
    }

    /**
     * @type {boolean}
     */
    get killDetection(): boolean {
        return this.$get("BugseeKillDetectionKey");
    }

    /**
     * @type {boolean}
     * @param val
     */
    set killDetection(val: boolean) {
        this.$set("BugseeKillDetectionKey", val);
    }

    /**
     * @type {number}
     */
    get videoScale(): number {
        return this.$get("VideoScale");
    }

    /**
     * @type {number}
     * @param val
     */
    set videoScale(val: number) {
        this.$set("VideoScale", val);
    }

    /**
     * @type {boolean}
     */
    get monitorBluetoothStatus(): boolean {
        return this.$get("MonitorBluetoothStatus");
    }

    /**
     * @type {boolean}
     * @param val
     */
    set monitorBluetoothStatus(val: boolean) {
        this.$set("MonitorBluetoothStatus", val);
    }
}
