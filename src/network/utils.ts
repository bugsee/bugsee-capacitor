import { execWrap } from "../common/communication";
import { includes, first } from "../common/utils";
import { NetworkEvent } from "../common/types";
import { SUPPORTED_CONTENT_TYPES } from "./constants";

export function sendNetworkEvent(netEvent: NetworkEvent): void {
    execWrap("logNetworkEvent", { event: JSON.stringify(netEvent) });
}

export function checkContentType(contentType: string): boolean {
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
