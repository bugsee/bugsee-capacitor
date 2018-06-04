import { execWrap } from "./common/communication";
import {
    NetworkEvent,
    NetworkInit,
    NetworkEventCallback,
    Callback,
    GenericObjectMap
} from "./common/types";
import {
    guid,
    includes,
    jsonStringify,
    first,
    isFunction,
    extend,
    omit,
    pick,
    clone,
    isObject
} from "./common/utils";

/* eslint-disable prefer-rest-params */

const DEFAULT_NETWORK_BODY_SIZE_LIMIT = 20 * 1024; // 20kb
const PRIMITIVES = ["string", "number", "boolean"];
const SUPPORTED_CONTENT_TYPES = [
    "application/json",
    "application/xml",
    "application/javascript",
    "application/x-javascript"
];
const INTERNAL_NET_FIELDS = [
    "id",
    "timestamp",
    "net_type",
    "isSupplement",
    "isFiltered",
    "override"
];
const READ_ONLY_NET_FIELDS = ["type", "method"];

/**
 * @type {Boolean}
 */
let filterCallback: Callback<NetworkEvent, NetworkEvent> | null;
/**
 * @type {Boolean}
 */
let isPatched = false;
/**
 * @type {Boolean}
 */
let isEnabled = false;
/**
 * @type {*}
 */
let lastOptions: any = {};

function doSendEvent(netEvent: NetworkEvent): void {
    execWrap("logNetworkEvent", [JSON.stringify(netEvent)]);
}

function filterNetworkEvent(rawNetEvent: NetworkEvent): NetworkEvent {
    if (filterCallback) {
        const internalEvent = pick(rawNetEvent, INTERNAL_NET_FIELDS);
        const cleanEvent = clone<NetworkEvent>(omit(rawNetEvent, INTERNAL_NET_FIELDS), true);

        let userEvent;

        try {
            userEvent = filterCallback(cleanEvent);
        } catch (e) {
            userEvent = null;
        }

        if (userEvent) {
            userEvent = omit(userEvent, INTERNAL_NET_FIELDS);
        }

        return extend<NetworkEvent>(
            userEvent,
            internalEvent,
            pick(rawNetEvent, READ_ONLY_NET_FIELDS),
            { isFiltered: true }
        );
    } else {
        rawNetEvent.isFiltered = true;
    }

    return rawNetEvent;
}

function doLogEvent(netEvent: NetworkEvent): void {
    const finalEvent = filterNetworkEvent(netEvent);

    if (finalEvent) {
        doSendEvent(finalEvent);
    }
}

function checkContentType(contentType: string): boolean {
    if (!contentType || typeof contentType !== "string") {
        return false;
    }

    const cleanContentType = first<string>(contentType.match(/^[^,; ]+/));

    if (cleanContentType) {
        return (
            /^text\/.*/i.test(cleanContentType) ||
            includes(SUPPORTED_CONTENT_TYPES, cleanContentType)
        );
    }

    return false;
}

function checkAndTransformBlob(blob: Blob, callback: NetworkEventCallback): void {
    if (!blob) {
        callback({ no_body_reason: "cant_read_data" });
        return;
    }

    const result = <NetworkEvent>{
        size: blob.size || 0
    };

    if (blob.size > lastOptions.maxNetworkBodySize) {
        result.no_body_reason = "size_too_large";
    } else if (!blob.type) {
        result.no_body_reason = "no_content_type";
    } else if (!checkContentType(blob.type)) {
        result.no_body_reason = "unsupported_content_type";
    } else {
        try {
            const reader = new FileReader();
            const failure = () => {
                result.no_body_reason = "cant_read_data";
                callback(result);
            };

            reader.onabort = failure;
            reader.onerror = failure;

            reader.onloadend = () => {
                if (!reader.result) {
                    result.no_body_reason = "cant_read_data";
                } else {
                    result.body = reader.result;
                }

                callback(result);
            };

            return reader.readAsText(blob);
        } catch (e) {
            result.body = "";
            result.no_body_reason = "cant_read_data";
        }
    }

    callback(result);
}

function extractResponseBody(xhr: XMLHttpRequest, callback: Callback<NetworkEvent, void>): void {
    let size = 0;
    let body = "";
    let noBodyReason = "";

    try {
        switch (xhr.responseType) {
            case "":
            case "text":
                body = String(xhr.responseText);
                break;

            case "json":
                body = JSON.stringify(xhr.response);
                break;

            case "blob":
                return checkAndTransformBlob(xhr.response, callback);

            default:
                noBodyReason = "unsupported_content_type";
                break;
        }
    } catch (e) {
        body = "";
        noBodyReason = "cant_read_data";
    }

    if (body) {
        size = body.length;
    }

    if (body && !noBodyReason && body.length > lastOptions.maxNetworkBodySize) {
        body = "";
        noBodyReason = "size_too_large";
    }

    return callback({
        body,
        size,
        no_body_reason: noBodyReason
    });
}

function checkAndTransformData(
    xhr: XMLHttpRequest,
    data: any,
    callback: Callback<NetworkEvent, void>
): void {
    const dataType = typeof data;

    let size = 0;
    let body = "";
    let noBodyReason = "";

    if (data) {
        if (includes(PRIMITIVES, dataType)) {
            body = String(data);
        } else if (Array.isArray(data)) {
            body = jsonStringify(data);
        } else if (data instanceof Document) {
            body = data.documentElement && data.documentElement.innerHTML;
        } else if ((<any>window).Blob && data instanceof (<any>window).Blob) {
            return checkAndTransformBlob(data, callback);
        } else if (data instanceof FormData) {
            if ((<any>data).forEach) {
                const dict = <GenericObjectMap>{};

                if ((<any>data).forEach) {
                    (<any>data).forEach((k: string, v: any) => {
                        dict[k] = v;
                    });
                }

                body = jsonStringify(dict);
            }
        }
    } else {
        const contentType = xhr.getResponseHeader("Content-Type");

        if (contentType) {
            if (checkContentType(contentType)) {
                if (data) {
                    body = String(data);
                } else if (xhr.readyState === 4) {
                    return extractResponseBody(xhr, callback);
                }
            } else {
                noBodyReason = "unsupported_content_type";
            }
        } else if (xhr.readyState === 4) {
            return extractResponseBody(xhr, callback);
        }
    }

    if (body) {
        size = body.length;
    }

    if (body && !noBodyReason && body.length > lastOptions.maxNetworkBodySize) {
        body = "";
        noBodyReason = "size_too_large";
    }

    callback({ body, size, no_body_reason: noBodyReason });
}

function getXhrResponseHeaders(xhr: XMLHttpRequest): GenericObjectMap {
    const headers = <GenericObjectMap>{};
    let headerStr = "";

    try {
        headerStr = xhr.getAllResponseHeaders();
    } catch (e) {
        // ignore error here
    }

    if (headerStr) {
        headerStr.split("\r\n").forEach((line: string) => {
            if (line) {
                const parts = line.trim().split(":");
                const headerName = (parts.shift() || "").trim();
                const headerValue = parts.join(":").trim();

                headers[headerName] = headerValue;
            }
        });
    }

    return headers;
}

function logXhrRequest(xhr: XMLHttpRequest, data: any): void {
    const { id, url, method, custom } = (<any>xhr).__bgs; // eslint-disable-line no-underscore-dangle

    const { headers } = custom;

    checkAndTransformData(xhr, data, bodyCheckResult => {
        doLogEvent({
            id,
            url,
            method,
            type: "before",
            size: bodyCheckResult.size || 0,
            no_body_reason: bodyCheckResult.no_body_reason,
            headers,
            body: bodyCheckResult.body || ""
        });
    });
}

function logXhrResponse(xhr: XMLHttpRequest, type: string): void {
    const bgs = (<any>xhr).__bgs; // eslint-disable-line no-underscore-dangle

    if (!bgs) {
        return;
    }

    const { id, url, method } = bgs;
    const error = type === "error" ? xhr.statusText : undefined;

    checkAndTransformData(xhr, null, bodyCheckResult => {
        const eventData = <NetworkEvent>{
            id,
            method,
            type,
            url: xhr.responseURL || url,
            status: xhr.status || 0,
            no_body_reason: bodyCheckResult.no_body_reason,
            error,
            size: bodyCheckResult.size || 0,
            headers: getXhrResponseHeaders(xhr),
            body: bodyCheckResult.body || ""
        };

        if (xhr.responseURL && url !== xhr.responseURL) {
            eventData.redirected_from = url;
        }

        doLogEvent(eventData);
    });
}

function patchXhr(): void {
    const originalXhr = (<any>window).XMLHttpRequest;

    const originalSend = originalXhr.prototype.send;
    const originalOpen = originalXhr.prototype.open;
    const originalSetH = originalXhr.prototype.setRequestHeader;

    originalXhr.prototype.open = function(method: string, url: string): void {
        if (isEnabled) {
            this.__bgs = {
                // eslint-disable-line no-underscore-dangle
                id: guid(),
                url,
                method,
                custom: {
                    headers: {},
                    body: ""
                }
            };
        }

        return originalOpen.apply(this, arguments);
    };

    originalXhr.prototype.setRequestHeader = function(header: string, value: any): void {
        if (isEnabled) {
            const bgs = this.__bgs; // eslint-disable-line no-underscore-dangle

            if (bgs) {
                bgs.custom.headers[header] = String(value);
            }
        }

        return originalSetH.apply(this, arguments);
    };

    originalXhr.prototype.send = function(data?: any) {
        if (isEnabled) {
            logXhrRequest(this, data);

            this.addEventListener("load", () => logXhrResponse(this, "complete"));
            this.addEventListener("error", () => logXhrResponse(this, "error"));
            this.addEventListener("timeout", () => logXhrResponse(this, "timeout"));
            this.addEventListener("abort", () => logXhrResponse(this, "cancel"));
        }

        return originalSend.apply(this, arguments);
    };
}

function patchFetch(): void {
    // For now, it seems that RN is using XHR-based polyfill for
    // fetch()
}

function patchWebSocket(): void {
    // TODO: TBD
    const originalWS = (<any>window).WebSocket;
}

export function setFilterCallback(fltCallback: Callback<NetworkEvent, NetworkEvent> | null): void {
    if (isFunction(fltCallback) || !fltCallback) {
        filterCallback = fltCallback;
    }
}

export function setupNetworkHandler(options: NetworkInit) {
    lastOptions = options || {}; // eslint-disable-line no-param-reassign
    lastOptions.maxNetworkBodySize =
        lastOptions.maxNetworkBodySize || DEFAULT_NETWORK_BODY_SIZE_LIMIT;

    if (!lastOptions.skipPatching && !isPatched) {
        isPatched = true;

        patchXhr();
        patchFetch();
        patchWebSocket();
    }

    isEnabled = true;
}

export function removeNetworkHandler(): void {
    isEnabled = false;
}
