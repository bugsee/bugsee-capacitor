package com.bugsee.capacitor;

/**
 * A JavaScript error carried as a plain throwable. The Bugsee backend will route these reports on this class name
 * ({@code CapacitorWebException}), and {@code consumer-rules.pro} keeps the name through R8 in a host app. Never rename or
 * nest it. The message is the JSON document the JavaScript layer built (contract A43), forwarded verbatim; there is no native
 * stack, because the frames are in the document.
 */
final class CapacitorWebException extends Throwable {
    CapacitorWebException(final String document) {
        super(document);
    }

    @Override
    public synchronized Throwable fillInStackTrace() {
        return this;
    }
}
