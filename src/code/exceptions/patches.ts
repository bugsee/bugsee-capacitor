import { patchMethod, wrapMethod, linkPatched, LINKED_PATCHED_NAME, replaceMethod } from "./common";

export interface ExceptionCallback {
    (e: Error): void;
}

function patchEventTarget(exceptionCallback: ExceptionCallback): void {
    const etPrototype = EventTarget.prototype;
    const originalAddEventListener = etPrototype.addEventListener;
    const originalRemoveEventListener = etPrototype.removeEventListener;

    if (originalAddEventListener && originalRemoveEventListener) {
        const newAddEventListener = function (
            this: any,
            type: string,
            listener: EventListenerOrEventListenerObject | null,
            options?: boolean | AddEventListenerOptions
        ) {
            let finalListener: any = listener;

            if (listener) {
                if (typeof listener === "function") {
                    finalListener = wrapMethod(listener, exceptionCallback);
                    linkPatched(listener, finalListener);
                } else if (listener && typeof listener.handleEvent === "function") {
                    finalListener = {
                        handleEvent: wrapMethod(listener.handleEvent, exceptionCallback),
                    };
                    linkPatched(listener, finalListener);
                }
            }

            return originalAddEventListener.call(this, type, finalListener, options);
        };

        const newRemoveEventListener = function (
            this: any,
            type: string,
            callback: EventListenerOrEventListenerObject | null,
            options?: EventListenerOptions | boolean
        ) {
            let finalCallback = callback;
            if (callback) {
                // check whether specified callback has our field set, and if it is
                // use it instead
                finalCallback = (callback as any)[LINKED_PATCHED_NAME] || callback;
            }
            return originalRemoveEventListener.call(this, type, finalCallback, options);
        };

        replaceMethod(etPrototype, "addEventListener", newAddEventListener);
        replaceMethod(etPrototype, "removeEventListener", newRemoveEventListener);
    }
}

function patchTimers(exceptionCallback: ExceptionCallback): void {
    [
        "requestAnimationFrame",
        "mozRequestAnimationFrame",
        "webkitRequestAnimationFrame",
        "msRequestAnimationFrame",
    ].forEach((methodName) => {
        patchMethod(window, methodName, true, exceptionCallback);
    });

    ["setTimeout", "setInterval", "setImmediate"].forEach((methodName) =>
        patchMethod(window, methodName, true, exceptionCallback)
    );
}

function patchQueueMicrotask(exceptionCallback: ExceptionCallback): void {
    if ((window as any).queueMicrotask) {
        patchMethod(window, "queueMicrotask", true, exceptionCallback);
    }
}

function patchCanvas(exceptionCallback: ExceptionCallback): void {
    if (typeof HTMLCanvasElement !== "undefined") {
        patchMethod(HTMLCanvasElement.prototype, "toBlob", true, exceptionCallback);
    }
}

export function applyPatches(exceptionCallback: ExceptionCallback): void {
    patchEventTarget(exceptionCallback);
    patchTimers(exceptionCallback);
    patchQueueMicrotask(exceptionCallback);
    patchCanvas(exceptionCallback);
}
