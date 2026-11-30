package com.bugsee.capacitor;

import com.bugsee.library.contracts.internal.BugseeWrapper;
import com.bugsee.library.contracts.internal.BugseeWrapperChannel;

/**
 * Registration with the SDK. Every registration builds a NEW wrapper
 * instance (reference identity matters), is serialised by one lock, and the
 * channel that arrives from {@code onWrapperChannelAvailable} replaces the stored one in a
 * volatile field that every forwarder reads. The previous channel is retired by the SDK and
 * would silently drop everything, so a forwarder must never keep its own copy.
 */
final class WrapperRegistry {
    /** The SDK entry point, as a seam so JVM tests never launch the real SDK. */
    interface Sink {
        void setWrapper(BugseeWrapper wrapper);
    }

    /** Builds the wrapper object for an identity. */
    interface Factory {
        CapacitorWrapper create(WrapperIdentity identity);
    }

    private final Object lock = new Object();
    private final Sink sink;
    private final Factory factory;
    private volatile BugseeWrapperChannel channel;
    private volatile CapacitorWrapper current;

    WrapperRegistry(final Sink sink, final Factory factory) {
        this.sink = sink;
        this.factory = factory;
    }

    /** @return true when the SDK accepted the new wrapper without throwing. */
    boolean register(final WrapperIdentity identity) {
        synchronized (lock) {
            final CapacitorWrapper previous = current;
            final CapacitorWrapper next = factory.create(identity);
            current = next;
            try {
                sink.setWrapper(next);
                return true;
            } catch (final Throwable t) {
                Diag.failure("setWrapper", t.getClass());
                current = previous;
                return false;
            }
        }
    }

    /** Called by the wrapper during registration. Store and return; do no work here. */
    void onChannel(final CapacitorWrapper from, final BugseeWrapperChannel next) {
        if (from == current && next != null) {
            channel = next;
        }
    }

    /** The latest channel, or null before the first registration delivered one. */
    BugseeWrapperChannel channel() {
        return channel;
    }

    CapacitorWrapper currentWrapper() {
        return current;
    }
}
