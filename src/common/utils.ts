import { Capacitor } from "@capacitor/core";
import { hex_sha1 } from "./sha1";
import { GenericObjectMap } from "./types";

/**
 * Checks whether specified value is Function
 * @param val {*}
 * @returns {boolean}
 */
export function isFunction(val: any): boolean {
    return typeof val === "function";
}

export function isUndefined(val: any): val is undefined {
    return val === undefined;
}

export function isNull(val: any): val is null {
    return val === null;
}

export function isNil(val: any): val is null | undefined {
    return val == null || val === undefined;
}

export function isEmpty(val: any): boolean {
    return isUndefined(val) || isNull(val);
}

export function isArray(val: any): boolean {
    return !isEmpty(val) && Array.isArray(val);
}

export function isObject(val: any): boolean {
    return !isEmpty(val) && !isArray(val) && typeof val === "object";
}

export function isString(val: any): val is string {
    return !isEmpty(val) && typeof val === "string";
}

export function first<T>(val: any): T | undefined {
    if (isEmpty(val) || !Array.isArray(val)) {
        return undefined;
    }

    if (!val.length) {
        return undefined;
    }

    return val[0];
}

export function extend<T extends GenericObjectMap>(...objs: any[]): T {
    const dst = objs[0];

    for (let i = 1; i < objs.length; i += 1) {
        const src = objs[i];
        const keys = Object.keys(src);
        const len = keys.length;

        for (let j = 0; j < len; j += 1) {
            const key = keys[j];

            if (Object.prototype.hasOwnProperty.call(src, key)) {
                dst[key] = src[key];
            }
        }
    }

    return dst;
}

export function pick<T, TResult extends GenericObjectMap>(obj: T, fields: string[]): TResult {
    const newObj = <TResult>{};

    if (isEmpty(obj) || isEmpty(fields)) {
        return newObj;
    }

    for (let i = 0; i < fields.length; i += 1) {
        const field = fields[i];
        const value = (<any>obj)[field];

        if (!isUndefined(value)) {
            (newObj as any)[field] = value;
        }
    }

    return newObj;
}

export function omit<T extends GenericObjectMap, TResult extends GenericObjectMap>(
    obj: T,
    fields: string[]
): TResult {
    const newObj = <TResult>{};

    if (isEmpty(obj) || isEmpty(fields)) {
        return newObj;
    }

    Object.keys(obj).forEach((key) => {
        if (!includes(fields, key)) {
            (newObj as any)[key] = obj[key];
        }
    });

    return newObj;
}

export function clone<T extends {}>(obj: T, isDeep?: boolean): T {
    if (isEmpty(obj)) {
        return obj;
    }

    if (!isDeep && isObject(obj)) {
        return Object.assign({}, obj);
    }

    const output = isArray(obj) ? <any>[] : <any>{};
    const keys = Object.keys(obj);

    for (const key in obj) {
        const v = obj[key];
        output[key] = isObject(v) || isArray(v) ? clone(v as {}) : v;
    }

    return output;
}

/**
 *
 * @private
 * @returns {String}
 */
function s4(): string {
    return (((1 + Math.random()) * 0x10000) | 0).toString(16).substring(1); // eslint-disable-line no-bitwise
}

/**
 *
 * @private
 * @param replacer
 * @param cycleReplacer
 * @returns {function(*=, *=): *}
 */
function serializer(
    replacer?: Function,
    cycleReplacer?: Function
): (k: string, v: any) => string | null {
    const stack = <string[]>[];
    const keys = <string[]>[];

    if (cycleReplacer == null) {
        cycleReplacer = function (key: string, value: any) {
            // eslint-disable-line no-param-reassign
            if (stack[0] === value) {
                return "[Circular ~]";
            }

            return `[Circular ~.${keys.slice(0, stack.indexOf(value)).join(".")}]`;
        };
    }

    return function (key: string, value: any): string | null {
        if (stack.length > 0) {
            const thisPos = stack.indexOf(this);

            ~thisPos ? stack.splice(thisPos + 1) : stack.push(this); // eslint-disable-line no-unused-expressions, no-bitwise
            ~thisPos ? keys.splice(thisPos, Infinity, key) : keys.push(key); // eslint-disable-line no-unused-expressions, no-bitwise

            if (~stack.indexOf(value) && cycleReplacer) {
                // eslint-disable-line no-unused-expressions, no-bitwise
                value = cycleReplacer.call(this, key, value); // eslint-disable-line no-param-reassign
            }
        } else {
            stack.push(value);
        }

        return replacer == null ? value : replacer.call(this, key, value);
    };
}

/**
 * Return GUID (Globally Unique IDentifier)
 * @returns {string}
 */
export function guid(): string {
    return `${s4()}${s4()}-${s4()}-${s4()}-${s4()}-${s4()}${s4()}${s4()}`;
}

/**
 *
 * @param collection
 * @param val
 * @returns {boolean}
 */
export function includes<T>(collection: T[], val: any): boolean {
    const len = collection.length;

    for (let i = 0; i < len; i += 1) {
        if (collection[i] === val) {
            return true;
        }
    }

    return false;
}

/**
 * Converts specified JS object into JSON string representation
 * and properly handles circular references in nested properties
 *
 * @param obj {*} Object to stringify
 * @param [replacer] {Function}
 * @param [spaces] {String}
 * @param [cycleReplacer] {Function}
 * @returns {string}
 */
export function jsonStringify(
    obj: any,
    replacer?: Function,
    space?: string | number,
    cycleReplacer?: Function
) {
    return JSON.stringify(obj, serializer(replacer, cycleReplacer), space);
}

/**
 * Calculates SHA1 for the specified message
 * @param message {String} Message to calculate SHA1 for
 * @returns {String} Calculated SHA1
 */
export function sha1(message: string): string {
    return hex_sha1(message);
}

/**
 * Method that does nothing. Can be used as a mock.
 */
export function noop() {}

/**
 * Returns the underlying runtime version string used in `wrapper_info.runtime.version`.
 *
 * Capacitor does not expose its own version at runtime, so this is
 * intentionally empty — the wrapper-plugin version (in `wrapper_info.version`)
 * already identifies the bridge build to the Bugsee backend.
 */
export function getRuntimeVersion(): string {
    return "";
}

/**
 * Normalises Capacitor.getPlatform() ("ios" / "android" / "web") into
 * the legacy Cordova `device.platform` casing ("iOS" / "Android") so
 * buildId hashes and platform branching stay byte-identical to the
 * Cordova plugin output.
 */
export function getPlatformName(): "iOS" | "Android" | "" {
    try {
        const p = Capacitor.getPlatform();
        if (p === "ios") return "iOS";
        if (p === "android") return "Android";
        return "";
    } catch (e) {
        return "";
    }
}
