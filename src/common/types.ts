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

// All enum constants and ordinals below match the authoritative
// Bugsee Android 7.x SDK source verbatim:
//   library/src/main/java/com/bugsee/library/contracts/options/{
//       FrameRate,IssueSeverity,LogLevel,VideoMode,VideoQuality
//   }.java
// Do not change the ordinals without updating the SDK source first.

export enum LogLevel {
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

/**
 * Mirrors the SDK's {@code IssueSeverity} enum. The TS-side type is
 * named {@code Severity} for brevity; constant names and ordinals
 * match the SDK exactly.
 */
export enum Severity {
    VeryLow = 1,
    Medium = 2,
    High = 3,
    Critical = 4,
    Blocker = 5,
}

/**
 * Video capture mode. Mirrors the SDK's {@code VideoMode} enum.
 *
 * Android-only; iOS ignores this option until iOS Bugsee 7.x ships.
 */
export enum VideoMode {
    None = 0,
    V1 = 1,
    V2 = 2,
    Fullscreen = 20,
    DirectBuffers = 21,
}

export enum VideoQuality {
    Default = 0,
    Medium = 1,
    High = 2,
}
