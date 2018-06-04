import { noop } from "./utils";
import { SERVICE_NAME } from "./constants";

const exec = require("cordova/exec");

export function execWrap(
    method: string,
    params: any[],
    callback?: Function,
    failCallback?: Function
): void {
    exec(callback || noop, failCallback || noop, SERVICE_NAME, method, params);
}
