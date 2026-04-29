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

/**
 * Convenience preset for common video frame rates. The underlying
 * Bugsee 7.x option (`captureVideoFrameRate`) accepts any positive
 * integer, so callers can also pass a raw fps number.
 */
export enum FrameRate {
    Low = 5,
    Medium = 15,
    High = 30,
}

export enum Severity {
    Low = 1,
    Medium = 2,
    High = 3,
    Critical = 4,
    Blocker = 5,
}

/**
 * Video capture mode. Mirrors the Bugsee Android 7.x
 * `com.bugsee.library.contracts.options.VideoMode` enum.
 *
 * Android-only; iOS ignores this option until iOS Bugsee 7.x ships.
 */
export enum VideoMode {
    None = 0,
    Fullscreen = 20,
    DirectBuffers = 21,
}

export enum VideoQuality {
    Default = 0,
    Medium = 1,
    High = 2,
}
