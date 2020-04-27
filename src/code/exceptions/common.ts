import { ExceptionCallback } from "./patches";

export const LINKED_ORIGINAL_NAME = "__bgs_original_link";
export const LINKED_PATCHED_NAME = "__bgs_patched_link";

export function linkOriginal(patched: any, original: any): void {
    patched[LINKED_ORIGINAL_NAME] = original;
}

export function linkPatched(original: any, patched: any): void {
    original[LINKED_PATCHED_NAME] = patched;
}

export function getPatched(original: any): any {
    return original[LINKED_ORIGINAL_NAME];
}

export function getOriginal(original: any): any {
    return original[LINKED_ORIGINAL_NAME];
}

export function isPropertyWritable(propertyDesc?: PropertyDescriptor): boolean {
    if (!propertyDesc) {
        return true;
    }

    if (propertyDesc.writable === false) {
        return false;
    }

    return !(typeof propertyDesc.get === "function" && typeof propertyDesc.set === "undefined");
}

export function wrapMethod(callback: any, exceptionCallback: Function): any {
    if (!callback) {
        return callback;
    }

    return function (this: unknown): any {
        try {
            return callback.apply(this, arguments);
        } catch (e) {
            exceptionCallback(e);
            throw e;
        }
    };
}

export function wrapMethodCallback(callback: any, exceptionCallback: Function): any {
    if (!callback) {
        return callback;
    }

    return function (this: any): any {
        let callbackParam = arguments.length > 0 ? arguments[0] : null;
        if (callbackParam) {
            arguments[0] = wrapMethod(callbackParam, exceptionCallback);
        }

        return callback.apply(this, arguments);
    };
}

export function replaceMethod(obj: any, methodName: string, newMethod: Function): boolean {
    if (Object.isFrozen(obj)) {
        return false;
    }

    const methodDescriptor = Object.getOwnPropertyDescriptor(obj, methodName);
    if (!isPropertyWritable(methodDescriptor)) {
        return false;
    }

    const originalMethod = obj[methodName];

    obj[methodName] = newMethod;

    if (originalMethod) {
        // this is required to make "toString()" return original value
        linkOriginal(newMethod, originalMethod);
    }

    return true;
}

export function patchMethod(
    obj: any,
    methodName: string,
    withCallback: boolean,
    exceptionCallback: ExceptionCallback
): void {
    if (Object.isFrozen(obj)) {
        return;
    }

    const descriptor = Object.getOwnPropertyDescriptor(obj, methodName);

    if (!isPropertyWritable(descriptor)) {
        return;
    }

    const originalMethod = obj[methodName];
    if (originalMethod) {
        const patchedMethod = withCallback
            ? wrapMethodCallback(originalMethod, exceptionCallback)
            : wrapMethod(originalMethod, exceptionCallback);

        obj[methodName] = patchedMethod;

        linkOriginal(patchedMethod, originalMethod);
        linkPatched(originalMethod, patchedMethod);
    }
}
