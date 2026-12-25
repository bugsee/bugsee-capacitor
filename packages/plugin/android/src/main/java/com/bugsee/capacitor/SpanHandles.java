package com.bugsee.capacitor;

import com.bugsee.library.contracts.performance.Span;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.WeakHashMap;

/**
 * The open spans (A40) this process holds, under opaque handles {@code sp-<n>}, numbered from 1 for the life of the process and never
 * reused. The table is bounded: adding a span at the limit evicts the oldest one, so a span the app forgot to finish cannot pile up. A
 * pure table: it never calls into a span, it hands back the entries it removed and the caller finishes them.
 *
 * <p>Each entry remembers the plugin instance that started it (its destruction cancels only its own spans) and the number of stops
 * that had begun when it was added (a stop's late answer cannot end the next run's spans).
 */
final class SpanHandles {
    /** At most this many spans are open at a time (wrapper policy); the oldest is evicted for the next. */
    static final int MAX_LIVE = 128;

    static final class Entry {
        final String handle;
        final Span span;
        final Object owner;
        final int stop;

        Entry(final String handle, final Span span, final Object owner, final int stop) {
            this.handle = handle;
            this.span = span;
            this.owner = owner;
            this.stop = stop;
        }
    }

    /** Mutual exclusion of the operations on the held spans; here because the table outlives a re-created plugin. */
    final Object opLock = new Object();

    private final Map<String, Entry> byHandle = new LinkedHashMap<>();
    private int next = 1;
    private int stopSeq;
    private long evictions;

    /** The plugin instances that were destroyed (compared by identity, weakly held so a destroyed instance can be collected). */
    private final Set<Object> released = Collections.newSetFromMap(new WeakHashMap<Object, Boolean>());

    /** True once {@link #removeOwned} ran for {@code owner}: a start for it is refused. */
    synchronized boolean isReleased(final Object owner) {
        return owner != null && released.contains(owner);
    }

    /**
     * Holds {@code span}; entries evicted to make room are appended to {@code evicted} (oldest first) for the caller to cancel.
     * Null (nothing held, nothing evicted) when {@code owner} was destroyed: nobody could ever finish the span.
     */
    synchronized String add(final Span span, final Object owner, final List<Entry> evicted) {
        if (isReleased(owner)) {
            return null;
        }
        while (byHandle.size() >= MAX_LIVE) {
            final Iterator<Entry> oldest = byHandle.values().iterator();
            evicted.add(oldest.next());
            oldest.remove();
            evictions++;
        }
        final String handle = "sp-" + next;
        next++;
        byHandle.put(handle, new Entry(handle, span, owner, stopSeq));
        return handle;
    }

    synchronized Entry get(final String handle) {
        return handle == null ? null : byHandle.get(handle);
    }

    synchronized Entry remove(final String handle) {
        return handle == null ? null : byHandle.remove(handle);
    }

    /** Removes every entry the SDK reports finished (a parent's finish cancels its open children); returns them. */
    synchronized List<Entry> removeFinished() {
        final List<Entry> gone = new ArrayList<>();
        final Iterator<Entry> it = byHandle.values().iterator();
        while (it.hasNext()) {
            final Entry e = it.next();
            boolean finished;
            try {
                finished = e.span.isFinished();
            } catch (final Throwable t) {
                Diag.failure("spanFinished", t.getClass());
                finished = true; // a span the SDK cannot answer for is not worth holding
            }
            if (finished) {
                gone.add(e);
                it.remove();
            }
        }
        return gone;
    }

    synchronized List<Entry> removeAll() {
        final List<Entry> gone = new ArrayList<>(byHandle.values());
        byHandle.clear();
        return gone;
    }

    /** Marks {@code owner} destroyed (later adds for it are refused) and removes what it holds; returns the entries for the caller to cancel. */
    synchronized List<Entry> removeOwned(final Object owner) {
        if (owner != null) {
            released.add(owner);
        }
        final List<Entry> gone = new ArrayList<>();
        final Iterator<Entry> it = byHandle.values().iterator();
        while (it.hasNext()) {
            final Entry e = it.next();
            if (e.owner == owner) {
                gone.add(e);
                it.remove();
            }
        }
        return gone;
    }

    /** A stop begins: what is held now belongs to a run that is ending. @return the number to hand to {@link #removeUpToStop} when the stop answers. */
    synchronized int beginStop() {
        stopSeq = stopSeq == Integer.MAX_VALUE ? 1 : stopSeq + 1;
        return stopSeq;
    }

    /** Removes what was added under stop {@code upToStop} or an earlier one; a span added after a later stop began is left alone. */
    synchronized List<Entry> removeUpToStop(final int upToStop) {
        final List<Entry> gone = new ArrayList<>();
        final Iterator<Entry> it = byHandle.values().iterator();
        while (it.hasNext()) {
            final Entry e = it.next();
            if (e.stop <= upToStop) {
                gone.add(e);
                it.remove();
            }
        }
        return gone;
    }

    /** How many spans were evicted at the limit over the life of the process (a count only; the caller logs it). */
    synchronized long evictions() {
        return evictions;
    }

    synchronized int size() {
        return byHandle.size();
    }
}
