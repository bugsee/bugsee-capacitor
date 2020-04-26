// @declaration: true

import { noop, isObject, isArray, isString, isFunction } from "./common/utils";
import { SERVICE_NAME } from "./common/constants";
import {
    Callback,
    SecureRect,
    Severity,
    LogLevel,
    FrameRate,
    ExceptionData,
    GenericObjectMap,
} from "./common/types";
import { AndroidLaunchOptions, IOSLaunchOptions, BugseeLaunchOptions } from "./options";
import { execWrap } from "./common/communication";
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

function logProccessedException(exception: ExceptionData, isHandled: boolean): void {
    const exceptionJson = JSON.stringify(exception);

    execWrap("logException", [exceptionJson, isHandled]);
}

function setupHandlers(options: BugseeLaunchOptions | null | undefined): void {
    options = options || new BugseeLaunchOptions();

    const localOptions = options.$serializeLocal();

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
    const serializedOptions = options ? options.$serialize() : <GenericObjectMap>{};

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
    launch(token: string, options?: BugseeLaunchOptions): void {
        if (token) {
            const params: any[] = [token, preHandleOptions(options)];

            this.$options = <BugseeLaunchOptions>options;

            setupHandlers(options);

            execWrap("launch", params);

            this.$isLaunched = true;
        } else {
            console.error("Token is required.");
        }
    }

    /**
     *
     * @param callback
     */
    stop(callback: Callback<void, void>): void {
        removeHandlers();

        execWrap("stop", [], () => {
            this.$isLaunched = false;

            if (callback) {
                (<any>callback)();
            }
        });
    }

    /**
     *
     * @param options
     */
    relaunch(options?: BugseeLaunchOptions): void {
        removeHandlers();

        const params = [];

        if (options) {
            params.push(preHandleOptions(options));
        }

        this.$options = <BugseeLaunchOptions>options;

        setupHandlers(options);

        execWrap("relaunch", params);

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
        const params = [];

        if (summary) {
            params.push(summary);
        }

        if (description) {
            params.push(description);
        }

        if (severity) {
            params.push(severity);
        }

        execWrap("showReportDialog", params);
    }

    /**
     * Upload Bugsee report without displaying any UI to the user
     * @param summary {String}
     * @param description {String}
     * @param severity {String}
     */
    upload(summary: string, description: string, severity: Severity): void {
        execWrap("upload", [summary, description, severity]);
    }

    /**
     *
     * @param name
     * @param params
     */
    event(name: string, params?: any): void {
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
        execWrap("trace", [name, value]);
    }

    /**
     *
     */
    pause(): void {
        execWrap("pause", []);
    }

    /**
     *
     */
    resume(): void {
        execWrap("resume", []);
    }

    /**
     *
     * @param message
     * @param level
     * @param timestamp
     */
    log(message: string, level?: LogLevel, timestamp?: Date): void {
        const params = <any[]>[message];

        if (level) {
            params.push(level);
        }

        if (timestamp) {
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
        execWrap("showFeedbackUI", []);
    }

    /**
     *
     * @param message
     */
    setDefaultFeedbackGreeting(message: string): void {
        execWrap("setDefaultFeedbackGreeting", [message]);
    }

    /**
     *
     * @param name
     * @param value
     */
    setAttribute(name: string, value: any): void {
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
    getAttribute(name: string, callback: Callback<string, void>): void {
        execWrap("getAttribute", [name], (rawResult: any) => {
            var result;

            if (isString(rawResult)) {
                try {
                    result = JSON.parse(rawResult);
                } catch (e) {
                    result = rawResult;
                }
            } else {
                result = rawResult;
            }

            callback(result);
        });
    }

    /**
     *
     * @param name
     */
    clearAttribute(name: string): void {
        execWrap("clearAttribute", [name]);
    }

    /**
     *
     */
    clearAllAttributes(): void {
        execWrap("clearAllAttributes", []);
    }

    /**
     *
     * @param callback
     */
    getEmail(callback: Callback<string, void>): void {
        execWrap("getEmail", [], callback);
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
        execWrap("clearEmail", []);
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
    getAllSecureRects(callback: Callback<SecureRect[], void>): void {
        if (!callback || !isFunction(callback)) {
            return;
        }

        execWrap("getAllSecureRects", [], (result: any) => {
            const rawRects = result || [];
            const rects = [];

            for (let i = 0; i < rawRects.length; ++i) {
                const rawRect = rawRects[i];

                rects.push({
                    x: rawRect[0],
                    y: rawRect[1],
                    width: rawRect[2],
                    height: rawRect[3],
                });
            }

            callback(rects);
        });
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
}
