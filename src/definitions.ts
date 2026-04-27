/**
 * TypeScript contract for the native Bugsee Capacitor plugin.
 *
 * Each method maps 1:1 to a Cordova action in the legacy plugin.
 * Argument shape is the single source of truth — iOS `BugseePlugin.m`
 * and Android `BugseePlugin.java` must read the exact same keys.
 */
export interface BugseePluginDefinition {
    // --- lifecycle ---
    launch(options: { token: string; options?: Record<string, any> }): Promise<void>;
    relaunch(options: { options?: Record<string, any> }): Promise<void>;
    stop(): Promise<void>;
    pause(): Promise<void>;
    resume(): Promise<void>;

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

    // --- email ---
    setEmail(options: { email: string }): Promise<void>;
    getEmail(): Promise<{ email: string | null }>;
    clearEmail(): Promise<void>;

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
