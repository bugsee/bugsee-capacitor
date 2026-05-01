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
import { BugseeLaunchOptions, createDefaultOptions } from "./options";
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

    execWrap("logException", { exception: exceptionJson, isHandled });
}

function setupHandlers(options: BugseeLaunchOptions | null | undefined): void {
    options = options || createDefaultOptions();

    const localOptions = BugseeLaunchOptions.seraializeLocal(options);

    if (options.captureNetwork !== false) {
        setupNetworkHandler(localOptions);
    }

    if (options.detectAndReportCrash !== false) {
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

    // We have JS-side network capture (XHR/fetch/WebSocket patches in
    // src/network/), so disable the iOS Bugsee 6.x WebView interception
    // layer to avoid double-counting the same event. The iOS bridge's
    // legacy translator maps this key onto the SDK's
    // `IgnoreWebViewNetwork` option.
    //
    // This key is intentionally NOT in Bugsee Android 7.x's
    // `Options.java` — 7.x removed the legacy WebView capture provider
    // entirely (see 7.0.0-beta6 release notes), so the Android side is
    // already not double-capturing and silently ignores this key.
    // Removable once iOS Bugsee 7.x ships and we drop the legacy
    // translator.
    serializedOptions["com.bugsee.option.capture.network.ignore-webview"] = true;

    return serializedOptions;
}

/**
 *
 */
export class BugseeImpl {
    readonly LaunchOptions = BugseeLaunchOptions;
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
            const serializedOptions = preHandleOptions(options);

            if (typeof structuredClone !== "undefined") {
                this.$options = structuredClone(<BugseeLaunchOptions>options);
            } else {
                this.$options = <BugseeLaunchOptions>options;
            }

            setupHandlers(options);

            await setAppVersion(null);

            await execWrapAsync("launch", { token, options: serializedOptions });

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

        const serializedOptions = options ? preHandleOptions(options) : undefined;

        if (typeof structuredClone !== "undefined") {
            this.$options = structuredClone(<BugseeLaunchOptions>options);
        } else {
            this.$options = <BugseeLaunchOptions>options;
        }

        setupHandlers(options);

        await execWrapAsync("relaunch", { options: serializedOptions });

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

        let defaultPriority = this.$options?.reportingDefaultBugPriority;
        defaultPriority = isNil(defaultPriority) ? Severity.High : defaultPriority;
        severity = isNil(severity) ? defaultPriority : severity;

        execWrap("showReportDialog", { summary, description, severity });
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

        let defaultPriority = this.$options?.reportingDefaultBugPriority;
        defaultPriority = isNil(defaultPriority) ? Severity.High : defaultPriority;
        severity = isNil(severity) ? defaultPriority : severity;

        execWrap("upload", { summary, description, severity });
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

        execWrap("event", { name, params });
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

        execWrap("trace", { name, value });
    }

    /**
     * Brackets a window where video capture and touch event recording
     * are blanked. Logs, events, and other non-visual data continue to
     * be captured. Pair with {@link endBlackout}.
     */
    startBlackout(): void {
        execWrap("startBlackout");
    }

    /** Ends a previously-started blackout window. */
    endBlackout(): void {
        execWrap("endBlackout");
    }

    /**
     * Returns whether the underlying native Bugsee SDK considers itself
     * launched. Useful as a probe when the JS-side launch promise
     * resolved but you suspect the native side is silently no-op-ing —
     * e.g. when the host app skipped the
     * `com.bugsee.android.gradle` plugin.
     */
    async isLaunched(): Promise<boolean> {
        const result = await execWrapAsync<{ launched: boolean }>("getLaunched");
        return result?.launched === true;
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

        const payload: { message: string; level: LogLevel; timestamp?: number } = {
            message,
            level,
        };

        if (timestamp && timestamp instanceof Date) {
            payload.timestamp = timestamp.getTime();
        }

        execWrap("log", payload);
    }

    /**
     *
     * @param topViewName
     */
    registerTopView(topViewName: string): void {
        // Magic trace name kept verbatim from Cordova plugin so existing
        // Bugsee backend top-view symbolication continues to fire.
        execWrap("trace", { name: "___cordovaview", value: topViewName });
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
        execWrap("setDefaultFeedbackGreeting", { message });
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

        execWrap("setAttribute", { name, value: rawValue });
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

        const result = await execWrapAsync<{ value: string | null }>("getAttribute", { name });
        const rawResult = result?.value ?? null;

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

        execWrap("clearAttribute", { name });
    }

    /**
     *
     */
    clearAllAttributes(): void {
        execWrap("clearAllAttributes");
    }

    /**
     * Returns the current user identifier (any string identifying the
     * end user — typically their email or internal user id).
     */
    async getUserIdentifier(): Promise<MaybeNil<string>> {
        const result = await execWrapAsync<{ userIdentifier: string | null }>(
            "getUserIdentifier"
        );
        return result?.userIdentifier ?? null;
    }

    /** Sets the current user identifier. */
    setUserIdentifier(userIdentifier: string): void {
        execWrap("setUserIdentifier", { userIdentifier });
    }

    /** Clears the current user identifier. */
    clearUserIdentifier(): void {
        execWrap("clearUserIdentifier");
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
        execWrap("addSecureRect", { x, y, width, height });
    }

    /**
     *
     * @param x
     * @param y
     * @param width
     * @param height
     */
    removeSecureRect(x: number, y: number, width: number, height: number): void {
        execWrap("removeSecureRect", { x, y, width, height });
    }

    /**
     *
     * @param callback
     */
    async getAllSecureRects(): Promise<MaybeNil<SecureRect[]>> {
        const result = await execWrapAsync<{ rects: number[][] }>("getAllSecureRects");
        const rawRects = result?.rects || [];
        const rects: SecureRect[] = [];

        try {
            for (let i = 0; i < rawRects.length; ++i) {
                const [x, y, width, height] = rawRects[i];
                rects.push({ x, y, width, height });
            }
        } catch (e) {}

        return rects;
    }

    /**
     * Removes every previously-registered secure rectangle.
     */
    async removeAllSecureRects(): Promise<void> {
        await execWrapAsync("removeAllSecureRects");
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
        execWrap("hideKeyboard", { hidden: !isVisible });
    }

    /**
     * Captures view hierarchy for the currently displayed layout
     */
    captureViewHierarchy(): void {
        execWrap("captureViewHierarchy");
    }
}
