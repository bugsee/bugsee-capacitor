import {
    NetworkEvent,
    NetworkInit,
    NetworkEventCallback,
    Callback,
    GenericObjectMap,
} from "../common/types";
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
    isObject,
    isString,
} from "../common/utils";
import { checkContentType, sendNetworkEvent } from "./utils";
import {
    PRIMITIVES,
    WEB_SOCKET_EVENTS,
    INTERNAL_NET_FIELDS,
    READ_ONLY_NET_FIELDS,
    DEFAULT_NETWORK_BODY_SIZE_LIMIT,
} from "./constants";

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

const socketMap = new Map<WebSocket, string>();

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
        sendNetworkEvent(finalEvent);
    }
}

function onSocketEvent(socket: WebSocket, eventType: string, ev: Event): void {
    if (isEnabled) {
        let id: string | undefined = "";

        if (socketMap.has(socket)) {
            id = socketMap.get(socket);

            if (eventType === "close" || eventType === "error") {
                // When closed or failed, remove ID from map
                socketMap.delete(socket);
            }
        } else {
            id = guid();

            socketMap.set(socket, id);
        }

        let body = ev && (<any>ev).data;
        let no_body_reason = "";
        let size = 0;

        if (body) {
            const bodyType = typeof body;

            if (isString(body)) {
                size = body.length;
                if (size > lastOptions.maxNetworkBodySize) {
                    body = "";
                    no_body_reason = "size_too_large";
                }
            } else if (!includes(PRIMITIVES, bodyType)) {
                body = "";
                no_body_reason = "unsupported_content_type";
            }
        }

        const payload = {
            id,
            url: socket.url,
            timestamp: Date.now(),
            type: eventType,
            net_type: "websocket",
            body,
            no_body_reason,
            size,
        };

        doLogEvent(payload);
    }
}

function patchWebSocket() {
    const OriginalWebSocket = WebSocket;

    (<any>self).WebSocket = function WrappedWebSocket(url: string, protocols?: string | string[]) {
        const self = new OriginalWebSocket(url, protocols);

        WEB_SOCKET_EVENTS.forEach((type) =>
            self.addEventListener(type, (ev: Event) => onSocketEvent(self, type, ev), true)
        );

        const originalSend = self.send;
        self.send = (data: any) => {
            originalSend.apply(self, arguments);

            onSocketEvent(self, "send", <any>{ data });
        };

        return self;
    } as any;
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

        patchWebSocket();
    }

    isEnabled = true;
}

export function removeNetworkHandler(): void {
    isEnabled = false;
}
