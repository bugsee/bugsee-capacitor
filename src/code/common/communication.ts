import { noop } from "./utils";
import { SERVICE_NAME } from "./constants";

declare let cordova: any;

let exec: any;

if (typeof require !== 'undefined') {
    exec = require('cordova/exec');
} else if (typeof cordova !== 'undefined') {
    if (cordova.exec) {
        exec = cordova.exec;
    } else if (cordova.require) {
        exec = cordova.require('cordova/exec');
    }
}

export function execWrap(
    method: string,
    params: any[],
    callback?: Function,
    failCallback?: Function
): void {
    if (exec) {
        exec(callback || noop, failCallback || noop, SERVICE_NAME, method, params);
    }
}
