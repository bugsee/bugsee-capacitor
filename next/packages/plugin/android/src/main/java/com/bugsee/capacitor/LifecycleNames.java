package com.bugsee.capacitor;

import com.bugsee.library.contracts.lifecycle.LifecycleEvents;

/** Lifecycle name handling. */
final class LifecycleNames {
    /** The SDK's own prefix, taken from its constants rather than typed here. */
    static final String PREFIX = derivePrefix();

    private LifecycleNames() {}

    /** Strips the prefix once; an unrecognised name is forwarded unchanged. */
    static String strip(final String eventType) {
        if (eventType == null) {
            return "";
        }
        if (eventType.startsWith(PREFIX) && eventType.length() > PREFIX.length()) {
            return eventType.substring(PREFIX.length());
        }
        return eventType;
    }

    private static String derivePrefix() {
        final String launched = LifecycleEvents.Launched;
        return launched.substring(0, launched.length() - "Launched".length());
    }
}
