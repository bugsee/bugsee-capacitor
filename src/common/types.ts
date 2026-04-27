export type GenericObjectMap = {
    [key: string]: any;
};

export type MaybeNil<T> = T | null | undefined;

export type Callback<T, TResult> = (result: T) => TResult;

export interface BugseeVersion extends Record<string, unknown> {
    version: string;
    build: string;
}

export interface NetworkEvent {
    id?: string;
    type?: string;
    url?: string;
    method?: string;
    no_body_reason?: string;
    headers?: {
        [key: string]: string;
    };
    body?: string;
    error?: string;
    size?: number;
    redirected_from?: string;
    isFiltered?: boolean;
}

export interface NetworkInit {
    skipPatching?: boolean;
    maxNetworkBodySize?: number;
}

export type NetworkEventCallback = (netEvent: NetworkEvent) => void;

export interface ConsoleEvent {
    text: string;
    level: LogLevel;
    isFiltered?: boolean;
}

export type ExceptionFrameData = {
    trace: string;
    user?: boolean;
    hidden?: boolean;
};

export type ExceptionData = {
    name: string;
    reason: string;
    frames: ExceptionFrameData[];
    signature?: string;
};

export type ExceptionLoggingCallback = (exception: ExceptionData, isHandled?: boolean) => void;

export interface SecureRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

export enum LogLevel {
    None = 0,
    Error = 1,
    Warning = 2,
    Info = 3,
    Debug = 4,
    Verbose = 5,
}

export enum FrameRate {
    Low = 1,
    Medium = 2,
    High = 3,
}

export enum Severity {
    Low = 1,
    Medium = 2,
    High = 3,
    Critical = 4,
    Blocker = 5,
}

export enum VideoMode {
    None = 0,
    V1 = 1,
    V2 = 2,
    V3 = 3,
}

export enum VideoQuality {
    Default = 0,
    Medium = 1,
    High = 2,
}
