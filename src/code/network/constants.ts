export const SUPPORTED_CONTENT_TYPES = [
    "application/json",
    "application/xml",
    "application/javascript",
    "application/x-javascript",
];

export const DEFAULT_NETWORK_BODY_SIZE_LIMIT = 20 * 1024; // 20kb

export const PRIMITIVES = ["string", "number", "boolean"];

export const INTERNAL_NET_FIELDS = [
    "id",
    "timestamp",
    "net_type",
    "isSupplement",
    "isFiltered",
    "override",
];

export const READ_ONLY_NET_FIELDS = ["type", "method"];

export const WEB_SOCKET_EVENTS = ["open", "close", "error", "message"];
