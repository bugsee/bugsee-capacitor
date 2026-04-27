import { registerPlugin } from "@capacitor/core";
import type { BugseePluginDefinition } from "../definitions";
import { SERVICE_NAME } from "./constants";
import { MaybeNil } from "./types";

const BugseeNative = registerPlugin<BugseePluginDefinition>(SERVICE_NAME, {
    web: () => import("../web").then((m) => new m.BugseeWeb()),
});

export { BugseeNative };

/**
 * Fire-and-forget native call. Errors are swallowed so callers
 * (which include patched console.log / fetch / XHR / window.onerror)
 * do not bubble runtime failures back into user code paths.
 */
export function execWrap(method: string, params?: MaybeNil<Record<string, any>>): void {
    try {
        const fn = (BugseeNative as any)[method];
        if (typeof fn !== "function") {
            console.warn(`Bugsee: native method "${method}" is not available`);
            return;
        }

        const result = fn.call(BugseeNative, params || {});
        if (result && typeof result.catch === "function") {
            result.catch(() => {
                /* swallow */
            });
        }
    } catch (e) {
        /* swallow */
    }
}

/**
 * Awaitable native call. Returns null if the bridge is not available
 * or the native side rejected — same contract as the legacy Cordova
 * implementation.
 */
export async function execWrapAsync<T>(
    method: string,
    params?: MaybeNil<Record<string, any>>
): Promise<MaybeNil<T>> {
    try {
        const fn = (BugseeNative as any)[method];
        if (typeof fn !== "function") {
            console.warn(`Bugsee: native method "${method}" is not available`);
            return null;
        }

        const result = await fn.call(BugseeNative, params || {});
        return result as T;
    } catch (e) {
        return null;
    }
}
