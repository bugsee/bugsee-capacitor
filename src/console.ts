import { execWrap } from "./common/communication";
import { ConsoleEvent, Callback, GenericObjectMap, LogLevel } from "./common/types";
import { extend, omit, pick, clone, isObject, jsonStringify, isFunction } from "./common/utils";

const INTERNAL_LOG_FIELDS = ["timestamp"];
const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug", "verbose", "time", "timeEnd"];
const CONSOLE_LOG_LEVELS = Object.freeze({
    log: 3,
    info: 3,
    warn: 2,
    error: 1,
    debug: 4,
    verbose: 5,
    time: 3,
    timeEnd: 3,
});

/**
 * @type Function
 */
let filterCallback: Callback<ConsoleEvent, ConsoleEvent> | null = null;
/**
 * @type Boolean
 */
let isPatched = false;
/**
 * @type Boolean
 */
let isEnabled = false;

function doSendEvent(logEvent: ConsoleEvent): void {
    execWrap("log", { message: logEvent.text, level: logEvent.level });
}

function filterConsoleEvent(rawConsoleEvent: ConsoleEvent): ConsoleEvent {
    if (filterCallback) {
        const internalEvent = pick(rawConsoleEvent, INTERNAL_LOG_FIELDS);
        const cleanEvent = clone<ConsoleEvent>(omit(rawConsoleEvent, INTERNAL_LOG_FIELDS), true);

        let userEvent;

        try {
            userEvent = filterCallback(cleanEvent);
        } catch (e) {
            userEvent = null;
        }

        if (userEvent) {
            userEvent = omit(userEvent, INTERNAL_LOG_FIELDS);
        }

        return extend<ConsoleEvent>(userEvent, internalEvent, { isFiltered: true });
    } else {
        rawConsoleEvent.isFiltered = true;
    }

    return rawConsoleEvent;
}

function hadleLogEvent(logEvent: ConsoleEvent): void {
    const finalEvent = filterConsoleEvent(logEvent);

    if (finalEvent) {
        doSendEvent(finalEvent);
    }
}

function stringifyArg(arg: any): string {
    const argType = typeof arg;

    if (argType === "string") {
        return arg;
    }

    if (Array.isArray(arg) || argType === "object") {
        try {
            // in some cases, serialization of the passed value
            // is impossible and the further call to
            // JSON.stringify will fail. specifically for
            // those cases we wrap the call with TRY.
            const stringifiedValue = jsonStringify(arg);
            return stringifiedValue;
        } catch (e) {}
    }

    return String(argType);
}

function logConsoleEvent(args: any[], method: string): void {
    hadleLogEvent({
        text: args.map(stringifyArg).join(" "),
        level: <LogLevel>(<any>CONSOLE_LOG_LEVELS)[method],
    });
}

function patchConsole(): void {
    if (isPatched) {
        return;
    }

    isPatched = true;

    CONSOLE_METHODS.forEach((method: string) => {
        const originalMethod = (<any>console)[method];
        const newMethod = function () {
            if (isEnabled) {
                logConsoleEvent(Array.from(arguments), method);
            }

            return originalMethod.apply(console, arguments);
        };

        (<any>console)[method] = newMethod;
    });
}

export function setFilterCallback(fltCallback: Callback<ConsoleEvent, ConsoleEvent> | null) {
    if (isFunction(fltCallback) || !fltCallback) {
        filterCallback = fltCallback;
    }
}

export function setupConsoleHandler(options: any): void {
    options = options || {}; // eslint-disable-line no-param-reassign

    if (!options.skipPatching) {
        patchConsole();
    }

    isEnabled = true;
}

export function removeConsoleHandler(): void {
    isEnabled = false;
}
