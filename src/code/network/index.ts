import { NetworkEvent, NetworkInit, Callback } from "../common/types";
import {
    setFilterCallback as setFilterCallbackXhr,
    setupNetworkHandler as setupNetworkHandlerXhr,
    removeNetworkHandler as removeNetworkHandlerXhr,
} from "./xhr";
import {
    setFilterCallback as setFilterCallbackWs,
    setupNetworkHandler as setupNetworkHandlerWs,
    removeNetworkHandler as removeNetworkHandlerWs,
} from "./websocket";

export function setFilterCallback(fltCallback: Callback<NetworkEvent, NetworkEvent> | null): void {
    setFilterCallbackXhr(fltCallback);
    setFilterCallbackWs(fltCallback);
}

export function setupNetworkHandler(options: NetworkInit) {
    setupNetworkHandlerXhr(options);
    setupNetworkHandlerWs(options);
}

export function removeNetworkHandler(): void {
    removeNetworkHandlerXhr();
    removeNetworkHandlerWs();
}
