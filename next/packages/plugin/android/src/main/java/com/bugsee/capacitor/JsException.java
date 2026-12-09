package com.bugsee.capacitor;

/**
 * A JavaScript error carried as a plain throwable. The SDK shows the class of a throwable, which a
 * wrapper cannot choose, so the JavaScript name travels in the message as {@code name: message}. The stack
 * is set from the parsed frames and never from the native call that built it.
 */
final class JsException extends Throwable {
    JsException(final String name, final String message, final StackTraceElement[] frames) {
        super(name + ": " + message);
        setStackTrace(frames);
    }

    @Override
    public synchronized Throwable fillInStackTrace() {
        return this;
    }
}
