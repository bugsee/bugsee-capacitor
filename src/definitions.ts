/**
 * TypeScript contract for the native Bugsee Capacitor plugin.
 *
 * Action names mirror the Bugsee Android 7.x public API. Argument
 * shape is the single source of truth — both iOS `BugseePlugin.m`
 * and Android `BugseePlugin.java` must read the exact same keys.
 *
 * Note on iOS: until iOS Bugsee 7.x ships, the iOS bridge maps each
 * 7.x-named action and option key onto the corresponding 6.x SDK
 * call. That translation layer is invisible to JS consumers.
 */
export interface BugseePluginDefinition {
    // --- lifecycle ---
    launch(options: { token: string; options?: Record<string, any> }): Promise<void>;
    relaunch(options: { options?: Record<string, any> }): Promise<void>;
    stop(): Promise<void>;
    /** Begin a video/touch blackout window. */
    startBlackout(): Promise<void>;
    /** End a previously-started blackout window. */
    endBlackout(): Promise<void>;
    /** Whether the underlying native SDK considers itself launched. */
    getLaunched(): Promise<{ launched: boolean }>;

    // --- reporting ---
    upload(options: { summary?: string; description?: string; severity?: number }): Promise<void>;
    showReportDialog(options: {
        summary?: string;
        description?: string;
        severity?: number;
    }): Promise<void>;
    showFeedbackUI(): Promise<void>;
    setDefaultFeedbackGreeting(options: { message: string }): Promise<void>;

    // --- events / traces / logs ---
    event(options: { name: string; params?: any }): Promise<void>;
    trace(options: { name: string; value: any }): Promise<void>;
    log(options: { message: string; level: number; timestamp?: number }): Promise<void>;
    logNetworkEvent(options: { event: string }): Promise<void>;
    logException(options: { exception: string; isHandled: boolean }): Promise<void>;

    // --- attributes ---
    setAttribute(options: { name: string; value: any }): Promise<void>;
    getAttribute(options: { name: string }): Promise<{ value: string | null }>;
    clearAttribute(options: { name: string }): Promise<void>;
    clearAllAttributes(): Promise<void>;

    // --- user identifier (replaces 6.x setEmail/getEmail/clearEmail) ---
    setUserIdentifier(options: { userIdentifier: string }): Promise<void>;
    getUserIdentifier(): Promise<{ userIdentifier: string | null }>;
    clearUserIdentifier(): Promise<void>;

    // --- secure rectangles ---
    addSecureRect(options: { x: number; y: number; width: number; height: number }): Promise<void>;
    removeSecureRect(options: {
        x: number;
        y: number;
        width: number;
        height: number;
    }): Promise<void>;
    getAllSecureRects(): Promise<{ rects: number[][] }>;
    removeAllSecureRects(): Promise<void>;

    // --- misc ---
    hideKeyboard(options: { hidden: boolean }): Promise<void>;
    captureViewHierarchy(): Promise<void>;
    getVersions(): Promise<{ version: string; build: string }>;
}
