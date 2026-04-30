import { WebPlugin } from "@capacitor/core";
import type { BugseePluginDefinition } from "./definitions";

/**
 * Web/PWA shim. Bugsee is a native crash and bug reporting SDK
 * with no browser implementation, so every method is a documented
 * no-op that resolves to a sensible default.
 *
 * Apps importing `bugsee-capacitor` from a non-native target
 * (PWA, SSR pre-render, unit tests) get a clean import without
 * runtime crashes; users see one warning per session per method.
 */
export class BugseeWeb extends WebPlugin implements BugseePluginDefinition {
    private warned = new Set<string>();

    private notImplemented(method: string): void {
        if (this.warned.has(method)) {
            return;
        }
        this.warned.add(method);
        console.warn(
            `Bugsee.${method} is not implemented on the web platform; call ignored.`
        );
    }

    async launch(_: { token: string; options?: Record<string, any> }): Promise<void> {
        this.notImplemented("launch");
    }

    async relaunch(_: { options?: Record<string, any> }): Promise<void> {
        this.notImplemented("relaunch");
    }

    async stop(): Promise<void> {
        this.notImplemented("stop");
    }

    async startBlackout(): Promise<void> {
        this.notImplemented("startBlackout");
    }

    async endBlackout(): Promise<void> {
        this.notImplemented("endBlackout");
    }

    async getLaunched(): Promise<{ launched: boolean }> {
        return { launched: false };
    }

    async upload(_: {
        summary?: string;
        description?: string;
        severity?: number;
    }): Promise<void> {
        this.notImplemented("upload");
    }

    async showReportDialog(_: {
        summary?: string;
        description?: string;
        severity?: number;
    }): Promise<void> {
        this.notImplemented("showReportDialog");
    }

    async showFeedbackUI(): Promise<void> {
        this.notImplemented("showFeedbackUI");
    }

    async setDefaultFeedbackGreeting(_: { message: string }): Promise<void> {
        this.notImplemented("setDefaultFeedbackGreeting");
    }

    async event(_: { name: string; params?: any }): Promise<void> {
        this.notImplemented("event");
    }

    async trace(_: { name: string; value: any }): Promise<void> {
        this.notImplemented("trace");
    }

    async log(_: { message: string; level: number; timestamp?: number }): Promise<void> {
        this.notImplemented("log");
    }

    async logNetworkEvent(_: { event: string }): Promise<void> {
        this.notImplemented("logNetworkEvent");
    }

    async logException(_: { exception: string; isHandled: boolean }): Promise<void> {
        this.notImplemented("logException");
    }

    async setAttribute(_: { name: string; value: any }): Promise<void> {
        this.notImplemented("setAttribute");
    }

    async getAttribute(_: { name: string }): Promise<{ value: string | null }> {
        this.notImplemented("getAttribute");
        return { value: null };
    }

    async clearAttribute(_: { name: string }): Promise<void> {
        this.notImplemented("clearAttribute");
    }

    async clearAllAttributes(): Promise<void> {
        this.notImplemented("clearAllAttributes");
    }

    async setUserIdentifier(_: { userIdentifier: string }): Promise<void> {
        this.notImplemented("setUserIdentifier");
    }

    async getUserIdentifier(): Promise<{ userIdentifier: string | null }> {
        this.notImplemented("getUserIdentifier");
        return { userIdentifier: null };
    }

    async clearUserIdentifier(): Promise<void> {
        this.notImplemented("clearUserIdentifier");
    }

    async addSecureRect(_: {
        x: number;
        y: number;
        width: number;
        height: number;
    }): Promise<void> {
        this.notImplemented("addSecureRect");
    }

    async removeSecureRect(_: {
        x: number;
        y: number;
        width: number;
        height: number;
    }): Promise<void> {
        this.notImplemented("removeSecureRect");
    }

    async getAllSecureRects(): Promise<{ rects: number[][] }> {
        this.notImplemented("getAllSecureRects");
        return { rects: [] };
    }

    async removeAllSecureRects(): Promise<void> {
        this.notImplemented("removeAllSecureRects");
    }

    async hideKeyboard(_: { hidden: boolean }): Promise<void> {
        this.notImplemented("hideKeyboard");
    }

    async captureViewHierarchy(): Promise<void> {
        this.notImplemented("captureViewHierarchy");
    }

    async getVersions(): Promise<{ version: string; build: string }> {
        this.notImplemented("getVersions");
        return { version: "", build: "" };
    }
}
