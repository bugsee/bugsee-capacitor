// @declaration: true

import { isObject, isArray, isString, isFunction, isNil } from "./common/utils";
import {
    Callback,
    SecureRect,
    Severity,
    LogLevel,
    FrameRate,
    ExceptionData,
    GenericObjectMap,
    MaybeNil,
    VideoMode,
    VideoQuality,
} from "./common/types";
import {
    AndroidLaunchOptions,
    IOSLaunchOptions,
    BugseeLaunchOptions,
    createDefaultOptions,
} from "./options";
import { execWrap, execWrapAsync } from "./common/communication";
import { setupExceptionHandling, logException, removeExceptionHandler } from "./exceptions/index";
import {
    setupNetworkHandler,
    removeNetworkHandler,
    setFilterCallback as setNetworkFilterCallback,
} from "./network/index";
import {
    setupConsoleHandler,
    removeConsoleHandler,
    setFilterCallback as setConsoleFilterCallback,
} from "./console";
import { setAppVersion } from "./version";

function logProccessedException(exception: ExceptionData, isHandled: boolean): void {
    const exceptionJson = JSON.stringify(exception);

    execWrap("logException", [exceptionJson, isHandled]);
}

function setupHandlers(options: BugseeLaunchOptions | null | undefined): void {
    options = options || createDefaultOptions();

    const localOptions = BugseeLaunchOptions.seraializeLocal(options);

    if (options.monitorNetwork !== false) {
        setupNetworkHandler(localOptions);
    }

    if (options.crashReport !== false) {
        setupExceptionHandling(logProccessedException);
    }

    if (options.captureLogs !== false) {
        setupConsoleHandler(localOptions);
    }
}

function removeHandlers(): void {
    removeConsoleHandler();
    removeNetworkHandler();
    removeExceptionHandler();
}

function preHandleOptions(options?: BugseeLaunchOptions): GenericObjectMap {
    const serializedOptions = options
        ? BugseeLaunchOptions.serialize(options)
        : <GenericObjectMap>{};

    // We have capturing code in our platform SDKs,
    // so we need to disable integrated WebView
    // network events capture to prevent duplicates
    serializedOptions.IgnoreWebViewNetwork = true;

    return serializedOptions;
}

/**
 *
 */
export class BugseeImpl {
    readonly AndroidLaunchOptions = AndroidLaunchOptions;
    readonly IOSLaunchOptions = IOSLaunchOptions;
    readonly LogLevel = LogLevel;
    readonly VideoMode = VideoMode;
    readonly VideoQuality = VideoQuality;
    readonly Severity = Severity;
    readonly FrameRate = FrameRate;

    private $options: BugseeLaunchOptions | null = null;
    private $localOptions: any = null;
    private $isLaunched = false;

    constructor() {}

    /**
     * Launches Bugsee using provided application token and launch options
     * @param token {String}
     * @param options {BugseeLaunchOptions}
     */
    async launch(token: string, options?: BugseeLaunchOptions): Promise<void> {
        if (token) {
            const params: any[] = [token, preHandleOptions(options)];

            if (typeof structuredClone !== "undefined") {
                this.$options = structuredClone(<BugseeLaunchOptions>options);
            } else {
                this.$options = <BugseeLaunchOptions>options;
            }

            setupHandlers(options);

            await setAppVersion(null);

            await execWrapAsync("launch", params);

            this.$isLaunched = true;
        } else {
            console.error("Token is required.");
        }
    }

    /**
     *
     * @param callback
     */
    async stop(): Promise<void> {
        removeHandlers();
        await execWrapAsync("stop");
    }

    /**
     *
     * @param options
     */
    async relaunch(options?: BugseeLaunchOptions): Promise<void> {
        removeHandlers();

        const params = [];

        if (options) {
            params.push(preHandleOptions(options));
        }

        if (typeof structuredClone !== "undefined") {
            this.$options = structuredClone(<BugseeLaunchOptions>options);
        } else {
            this.$options = <BugseeLaunchOptions>options;
        }

        setupHandlers(options);

        await execWrapAsync("relaunch", params);

        this.$isLaunched = true;
    }

    /**
     * Show screen where user can fill required information
     * and push report to Bugsee servers
     * @param summary {String}
     * @param description {String}
     * @param severity {String}
     */
    showReportDialog(summary?: string, description?: string, severity?: Severity): void {
        summary = summary || "";
        description = description || "";

        let defaultPriority = this.$options?.defaultBugPriority;
        defaultPriority = isNil(defaultPriority) ? Severity.High : defaultPriority;
        severity = isNil(severity) ? defaultPriority : severity;

        execWrap("showReportDialog", [summary, description, severity]);
    }

    /**
     * Upload Bugsee report without displaying any UI to the user
     * @param summary {String}
     * @param description {String}
     * @param severity {String}
     */
    upload(summary?: string, description?: string, severity?: Severity): void {
        summary = summary || "";
        description = description || "";

        let defaultPriority = this.$options?.defaultBugPriority;
        defaultPriority = isNil(defaultPriority) ? Severity.High : defaultPriority;
        severity = isNil(severity) ? defaultPriority : severity;

        execWrap("upload", [summary, description, severity]);
    }

    /**
     *
     * @param name
     * @param params
     */
    event(name: string, params?: any): void {
        if (!name) {
            console.warn("Bugsee: Event name is missing. No event was added.");
            return;
        }

        const $params = [name];

        if (params) {
            $params.push(params);
        }

        execWrap("event", $params);
    }

    /**
     *
     * @param name
     * @param value
     */
    trace(name: string, value: any): void {
        if (!name) {
            console.warn("Bugsee: Trace name is missing. No trace was added.");
            return;
        }

        execWrap("trace", [name, value]);
    }

    /**
     *
     */
    pause(): void {
        execWrap("pause");
    }

    /**
     *
     */
    resume(): void {
        execWrap("resume");
    }

    /**
     *
     * @param message
     * @param level
     * @param timestamp
     */
    log(message: string, level?: LogLevel, timestamp?: Date): void {
        // message should not be null or undefined
        message = message || "";
        level = level || LogLevel.Info;

        const params = <any[]>[message, level];

        if (timestamp && timestamp instanceof Date) {
            params.push(timestamp.getTime());
        }

        execWrap("log", params);
    }

    /**
     *
     * @param topViewName
     */
    registerTopView(topViewName: string): void {
        execWrap("trace", ["___cordovaview", topViewName]);
    }

    /**
     *
     */
    showFeedbackUI(): void {
        execWrap("showFeedbackUI");
    }

    /**
     *
     * @param message
     */
    setDefaultFeedbackGreeting(message: string): void {
        message = message || "";
        execWrap("setDefaultFeedbackGreeting", [message]);
    }

    /**
     *
     * @param name
     * @param value
     */
    setAttribute(name: string, value: any): void {
        if (!name) {
            console.warn("Bugsee: Attribute name is missing. Attribute was not set.");
            return;
        }

        let rawValue = "";

        if (isObject(value) || isArray(value)) {
            rawValue = JSON.stringify(value);
        } else {
            rawValue = value;
        }

        execWrap("setAttribute", [name, rawValue]);
    }

    /**
     *
     * @param name
     * @param callback
     */
    async getAttribute(name: string): Promise<any> {
        if (!name) {
            return Promise.resolve(null);
        }

        const rawResult = await execWrapAsync<string>("getAttribute", [name]);

        if (isString(rawResult)) {
            try {
                return JSON.parse(rawResult);
            } catch (e) {}
        }

        return rawResult;
    }

    /**
     *
     * @param name
     */
    clearAttribute(name: string): void {
        if (!name) {
            return;
        }

        execWrap("clearAttribute", [name]);
    }

    /**
     *
     */
    clearAllAttributes(): void {
        execWrap("clearAllAttributes");
    }

    /**
     *
     * @param callback
     */
    async getEmail(): Promise<MaybeNil<string>> {
        return execWrapAsync<string>("getEmail");
    }

    /**
     *
     * @param email
     */
    setEmail(email: string): void {
        execWrap("setEmail", [email]);
    }

    /**
     *
     */
    clearEmail(): void {
        execWrap("clearEmail");
    }

    /**
     *
     * @param exception
     */
    logException(exception: any): void {
        logException(exception, true);
    }

    /**
     *
     * @param x
     * @param y
     * @param width
     * @param height
     */
    addSecureRect(x: number, y: number, width: number, height: number): void {
        execWrap("addSecureRect", [x, y, width, height]);
    }

    /**
     *
     * @param x
     * @param y
     * @param width
     * @param height
     */
    removeSecureRect(x: number, y: number, width: number, height: number): void {
        execWrap("removeSecureRect", [x, y, width, height]);
    }

    /**
     *
     * @param callback
     */
    async getAllSecureRects(): Promise<MaybeNil<SecureRect[]>> {
        const rawRects = (await execWrapAsync<number[][]>("getAllSecureRects")) || [];
        const rects = [];

        try {
            for (let i = 0; i < rawRects.length; ++i) {
                const [x, y, width, height] = rawRects[i];
                rects.push({ x, y, width, height });
            }
        } catch (e) {}

        return rects;
    }

    /**
     *
     * @param callback
     */
    setNetworkFilter(callback: Callback<any, any>): void {
        setNetworkFilterCallback(callback);
    }

    /**
     *
     * @param callback
     */
    setLogFilter(callback: Callback<any, any> | null): void {
        setConsoleFilterCallback(callback);
    }

    /**
     *
     * @param isVisible {Boolean}
     */
    setKeyboardVisibility(isVisible: boolean): void {
        execWrap("hideKeyboard", [!isVisible]);
    }

    /**
     * Captures view hierarchy for the currently displayed layout
     */
    captureViewHierarchy(): void {
        execWrap("captureViewHierarchy");
    }
}
