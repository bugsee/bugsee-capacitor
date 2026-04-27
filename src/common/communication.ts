import { noop } from "./utils";
import { SERVICE_NAME } from "./constants";
import { MaybeNil } from "./types";

declare let cordova: any;

let exec: any;

try {
    let execAvailable = true;
    if (typeof cordova !== "undefined") {
        execAvailable = cordova.platformId !== "browser";
    }

    if (execAvailable) {
        if (typeof require !== "undefined") {
            exec = require("cordova/exec");
        } else if (typeof cordova !== "undefined") {
            if (cordova.exec) {
                exec = cordova.exec;
            } else if (cordova.require) {
                exec = cordova.require("cordova/exec");
            }
        }
    }
} catch (e) {}

export function execWrap(
    method: string,
    params?: MaybeNil<any[]>,
    callback?: Function,
    failCallback?: Function
): void {
    if (exec) {
        exec(callback || noop, failCallback || noop, SERVICE_NAME, method, params || []);
    } else {
        console.warn("Cordova exec not available");
    }
}

export async function execWrapAsync<T>(
    method: string,
    params?: MaybeNil<any[]>
): Promise<MaybeNil<T>> {
    return new Promise((resolve, reject) => {
        if (exec) {
            exec(
                (result: T) => {
                    resolve(result);
                },
                reject,
                SERVICE_NAME,
                method,
                params || []
            );
        } else {
            console.warn("Cordova exec not available");
            resolve(null);
        }
    });
}
