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
    /** Facts only native knows (the Capacitor runtime version); laid over the context of every identity that is registered. Empty until the early provider sets it (or, if the host removed it, the plugin's load). */
    private volatile java.util.Map<String, String> nativeFacts = java.util.Collections.emptyMap();
    /** JS said it is ready: every channel, already delivered or arriving later, gets its startup hold released. */
    private volatile boolean readyRequested;
    /**
     * A native launch was accepted and the hold has neither been released nor given up since: the only state in which an abandoned
     * hold means a recording exists. Guarded by {@link #lock}. The SDK's own release is sticky for the process (a release before the first
     * launch means no hold at all), so nothing releases before this is set: a slow JS start keeps the hold. It is set just before the SDK is called, see {@link #startWatchingHold}.
     */
    private boolean holdWatched;
    /** Numbers the launches that reached {@link #startWatchingHold}; never decreases. Guarded by {@link #lock}. */
    private long launchSeq;
    /** The launches the SDK has neither refused nor a completed stop ended; the watch needs at least one. Guarded by {@link #lock}. */
    private final java.util.TreeSet<Long> liveLaunches = new java.util.TreeSet<>();

    WrapperRegistry(final Sink sink, final Factory factory) {
        this.sink = sink;
        this.factory = factory;
    }

    /** Facts native adds to the context of every registered identity, over what JS sent. Set before the first registration. */
    void setNativeFacts(final java.util.Map<String, String> facts) {
        nativeFacts = facts == null ? java.util.Collections.<String, String>emptyMap() : new java.util.LinkedHashMap<>(facts);
    }

    /** Sets the facts only when none were set yet (the provider normally has, a host that removed it leaves it to the plugin's load). */
    void setNativeFactsIfAbsent(final java.util.Map<String, String> facts) {
        synchronized (lock) {
            if (nativeFacts.isEmpty()) {
                setNativeFacts(facts);
            }
        }
    }

    /** @return true when the SDK accepted the new wrapper without throwing. */
    boolean register(final WrapperIdentity identity) {
        synchronized (lock) {
            final CapacitorWrapper previous = current;
            final CapacitorWrapper next = factory.create(identity.withFacts(nativeFacts));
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

    /** Called by the wrapper during registration. Stores the channel; releases its hold once if JS already said ready. */
    void onChannel(final CapacitorWrapper from, final BugseeWrapperChannel next) {
        if (from == current && next != null) {
            channel = next;
            if (readyRequested) {
                releaseHold(next);
            }
        }
    }

    /**
     * JS is ready. Remembered (so a channel that has not arrived yet is released on arrival) and applied to
     * the latest channel now, if there is one. Repeating it is harmless.
     *
     * @return false when releasing the hold on the existing latest channel threw
     */
    boolean requestReady() {
        synchronized (lock) {
            holdWatched = false;
            readyRequested = true; // in the same step, so a launch accepted meanwhile does not start a watch on a released hold
        }
        final BugseeWrapperChannel latest = channel;
        return latest == null || releaseHold(latest);
    }

    /**
     * A native launch is starting: from now on a hold that is never released leaves a recording black, so it is watched. Called just
     * BEFORE the SDK is called (it is held from its first frame), so a trigger that lands inside the call is not lost; the price is that
     * if the SDK then refuses the launch after such a trigger already gave the hold up, the SDK's sticky release is spent without a
     * launch (the next launch in this process is not held; main is masked until a page publishes, and a launch publishes first).
     *
     * @return the launch's number, to hand to {@link #cancelWatchingHold} if the SDK refuses it, or -1 when the hold was released already
     */
    long startWatchingHold() {
        synchronized (lock) {
            if (readyRequested) {
                return -1;
            }
            final long seq = ++launchSeq;
            liveLaunches.add(seq);
            holdWatched = true;
            return seq;
        }
    }

    /**
     * The SDK refused launch {@code seq}: nothing records for it. When no live launch is left (every launch was refused, or a stop ended
     * the others) the watch is off. It never turns a watch on: one that was released or given up stays off.
     */
    void cancelWatchingHold(final long seq) {
        synchronized (lock) {
            liveLaunches.remove(seq);
            if (liveLaunches.isEmpty()) {
                holdWatched = false;
            }
        }
    }

    /** The newest live launch now (0: none): a stop reads it when it starts. */
    long liveLaunch() {
        synchronized (lock) {
            return liveLaunches.isEmpty() ? 0 : liveLaunches.last();
        }
    }

    /**
     * A stop completed: the SDK runs it stopped (the launches live when it began, {@code liveAtStart} and older) are over and nothing of
     * them records. A launch the SDK accepted after the stop began stays live and keeps the watch: a stop that completes late (after its
     * deadline answered failed and the app launched again) does not end the new launch's watch. With none left the next launch is held again.
     */
    void stopWatchingHold(final long liveAtStart) {
        synchronized (lock) {
            liveLaunches.headSet(liveAtStart, true).clear();
            if (liveLaunches.isEmpty()) {
                holdWatched = false;
            }
        }
    }

    /**
     * Takes the watch away from the caller that gives the hold up: true for exactly one caller per watched launch, so the
     * hold is given up once and never when it was released normally or never watched.
     */
    boolean takeHoldWatch() {
        synchronized (lock) {
            final boolean was = holdWatched;
            holdWatched = false;
            return was;
        }
    }

    private static boolean releaseHold(final BugseeWrapperChannel target) {
        try {
            target.onWrapperReady();
            return true;
        } catch (final Throwable t) {
            Diag.failure("wrapperReady", t.getClass());
            return false;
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
