import { sha1, isFunction } from "./common/utils";
import { execWrap } from "./common/communication";
import {
    GenericObjectMap,
    ExceptionData,
    ExceptionFrameData,
    ExceptionLoggingCallback
} from "./common/types";

const SF_REGEX = /^(?:(?:(.*?)@)*(.*)(?::(\d+))(?::(\d+))|(?:(?:\s*at\s*)*([^ ]+)\s*\((.*?)(?::(\d+):(\d+))*\)))$/gi;
const ERROR_TYPES = [
    "EvalError",
    "InternalError",
    "RangeError",
    "ReferenceError",
    "SyntaxError",
    "TypeError",
    "URIError"
];
let buildId = "";
let loggerMethod: ExceptionLoggingCallback | null | undefined = null;
let isEnabled = false;
let isPatched = false;

execWrap(
    "getAppVersion",
    [],
    (result: string) => {
        buildId = sha1(result);
    },
    () => {
        buildId = sha1(Math.random().toString(36));
    }
);

function calcSignature(name: string, frames: ExceptionFrameData[]): string {
    const allFrames = frames.map((frame: ExceptionFrameData) => frame.trace).join("");

    return sha1(name + allFrames + buildId);
}

function getErrorName(exception: Error): string | null {
    let errName = "";

    for (let i = 0; i < ERROR_TYPES.length; ++i) {
        errName = ERROR_TYPES[i];

        const PossibleError = <any>(<any>window)[errName];
        if (PossibleError && exception instanceof PossibleError) {
            return errName;
        }
    }

    return null;
}

function handleStackFrame(frameTrace: string): string {
    SF_REGEX.lastIndex = 0;
    let m = SF_REGEX.exec(frameTrace);

    if (m && m.length) {
        const method = m[1] || m[5] || "<anonymous>";
        let file = m[2] || m[6] || "";
        const line = m[3] || m[7] || 0;
        const col = m[4] || m[8] || 0;

        // 'file' is a full path to target resource. Take basename
        let fileParts = file.split("/");
        file = fileParts[fileParts.length - 1];

        return `${method} () (${file}:${line}:${col})`;
    }

    return frameTrace;
}

export function logException(exception: any, isHandled?: boolean): void {
    if (isEnabled && loggerMethod && exception) {
        const stack = exception.stack;

        let name = getErrorName(exception);
        let reason = "";
        let frames = <ExceptionFrameData[]>[];

        if (stack) {
            const lines = stack.split("\n");
            let message = exception.message || "";

            // Check whether stack contains message as first line
            if (lines.length && !lines[0].match(SF_REGEX)) {
                message = lines.shift() || message;
            }

            frames = lines.map((frame: string) => {
                return {
                    trace: handleStackFrame(frame),
                    user: true
                };
            });

            if (name) {
                reason = message.replace(name + ":", "").trim();
            } else {
                name = "Error";
                reason = message;
            }
        } else {
            name = "Error";
            reason = exception.message || "";
        }

        // Log BugseeException
        loggerMethod(
            <ExceptionData>{
                name: name,
                reason: reason,
                frames: frames,
                signature: calcSignature(name, frames)
            },
            isHandled || false
        );
    }
}

function logRejection(e: PromiseRejectionEvent) {
    if (isEnabled && e && e.reason) {
        logException(e.reason);
    }
}

function logError(
    evt: ErrorEvent,
    url: string,
    lineNumber: number,
    colNumber: number,
    error: Error
): void {
    if (isEnabled && loggerMethod) {
        if (error && error.stack) {
            return logException(error);
        }

        if (evt.error && evt.error.stack) {
            return logException(evt.error);
        }

        var msg = evt.message || "";
        var filename = url || evt.filename;
        var lineno = lineNumber || evt.lineno;

        const exception = <ExceptionData>{
            name: "",
            reason: msg,
            frames: [
                {
                    trace: "<unknown> (" + filename + ":" + lineno + ")"
                }
            ]
        };

        exception.signature = calcSignature(exception.name, exception.frames);

        loggerMethod(exception, false);
    }
}

function patch(obj: Object, methodName: string, replace: Function): void {
    const originalMethod = (<any>obj)[methodName];
    (<any>obj)[methodName] = replace(originalMethod);
}

function wrapListener(listener: Function) {
    if (!isFunction(listener)) {
        return listener;
    }

    if (!(<any>listener).bugsee_wrp) {
        (<any>listener).bugsee_wrp = function() {
            try {
                return listener.apply(this, arguments);
            } catch (e) {
                logException(e);

                throw e;
            }
        };

        (<any>listener).bugsee_wrp.bugsee_wrp = (<any>listener).bugsee_wrp;
    }

    return (<any>listener).bugsee_wrp;
}

function timerWrapper(listener: Function) {
    return function(func: Function, timeout: number) {
        if (isFunction(func)) {
            func = wrapListener(func);
            var args = Array.prototype.slice.call(arguments, 2);
            return listener(function() {
                func.apply(this, args);
            }, timeout);
        } else {
            return listener(func, timeout);
        }
    };
}

function handleEvents() {
    // Error events
    window.addEventListener("error", <any>logError, true);
    window.addEventListener("unhandledrejection", logRejection, true);
}

function patchAsync() {
    // Patch async methods
    patch(window, "setTimeout", timerWrapper);
    patch(window, "setInterval", timerWrapper);
    patch(window, "requestAnimationFrame", function(listener: Function) {
        return function(callback: Function) {
            return listener(wrapListener(callback));
        };
    });
}

function patchObjects() {
    // Wrapping event handlers attaching/detaching
    Object.getOwnPropertyNames(window).forEach(function(wKey: string) {
        const item = <any>(<any>window)[wKey];

        if (!item || !item.prototype) {
            return;
        }

        const prototype = item.prototype;

        if (prototype && prototype.hasOwnProperty && prototype["addEventListener"]) {
            patch(prototype, "addEventListener", function(originalMethod: Function) {
                // Don't use arrow function here to keep original contest and 'this'
                return function(
                    type: string,
                    listener: EventListenerObject,
                    useCapture?: boolean,
                    wantsUntrusted?: boolean
                ) {
                    try {
                        if (listener && listener.handleEvent) {
                            listener.handleEvent = wrapListener(listener.handleEvent);
                        }
                    } catch (err) {
                        // TODO: Log error?
                    }

                    return originalMethod.call(
                        this,
                        type,
                        wrapListener(<any>listener),
                        useCapture,
                        wantsUntrusted
                    );
                };
            });

            patch(prototype, "removeEventListener", function(originalMethod: Function) {
                return function(
                    type: string,
                    listener: EventListenerOrEventListenerObject,
                    useCapture?: boolean,
                    wantsUntrusted?: boolean
                ) {
                    originalMethod.call(this, type, listener, useCapture, wantsUntrusted);
                    return originalMethod.call(
                        this,
                        type,
                        wrapListener(<any>listener),
                        useCapture,
                        wantsUntrusted
                    );
                };
            });
        }
    });
}

export function setupExceptionHandling(loggingCallback?: ExceptionLoggingCallback) {
    loggerMethod = loggingCallback;

    if (!isPatched) {
        isPatched = true;

        handleEvents();
        patchAsync();
        patchObjects();
    }

    isEnabled = true;
}

export function removeExceptionHandler(): void {
    isEnabled = false;
}
