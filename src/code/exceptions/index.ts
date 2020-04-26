import { sha1, isFunction } from "../common/utils";
import { execWrap } from "../common/communication";
import {
    GenericObjectMap,
    ExceptionData,
    ExceptionFrameData,
    ExceptionLoggingCallback,
} from "../common/types";
import { applyPatches } from "./patches";

const WRAPPED_LINK_NAME = "__bgs_original";
const SF_REGEX = /^(?:(?:(.*?)@)*(.*)(?::(\d+))(?::(\d+))|(?:(?:\s*at\s*)*([^ ]+)\s*\((.*?)(?::(\d+):(\d+))*\)))$/gi;
const ERROR_TYPES = [
    "EvalError",
    "InternalError",
    "RangeError",
    "ReferenceError",
    "SyntaxError",
    "TypeError",
    "URIError",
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
        let stack = exception.stack;

        if (!stack) {
            // usually this means that non-Error instance was thrown
            
            try {
                throw new Error(String(exception));
            } catch (e) {
                exception = e;
            }

            stack = exception.stack;
        }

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
                    user: true,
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
                signature: calcSignature(name, frames),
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
                    trace: "<unknown> (" + filename + ":" + lineno + ")",
                },
            ],
        };

        exception.signature = calcSignature(exception.name, exception.frames);

        loggerMethod(exception, false);
    }
}

function handleEvents() {
    // Error events
    window.addEventListener("error", <any>logError, true);
    window.addEventListener("unhandledrejection", logRejection, true);
}

export function setupExceptionHandling(loggingCallback?: ExceptionLoggingCallback) {
    loggerMethod = loggingCallback;

    if (!isPatched) {
        isPatched = true;

        handleEvents();
        applyPatches(logException);
    }

    isEnabled = true;
}

export function removeExceptionHandler(): void {
    isEnabled = false;
}
