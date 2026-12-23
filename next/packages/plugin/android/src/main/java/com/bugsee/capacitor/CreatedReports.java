package com.bugsee.capacitor;

import com.bugsee.library.contracts.reporting.Report;

/**
 * The one created report (A37) this process may hold, under an opaque handle, with a deadline on every stage so nothing the app
 * forgot is kept for good.
 *
 * <p>States: idle; RESERVED (the SDK was asked, its listener has not answered: bounded by the create timeout); HELD (handed to JS:
 * bounded by the time to live). A second request while one is reserved or held is refused, so a forgotten report cannot be joined by
 * another. The SDK has no way to cancel a created report, so the rate limit bounds how many can be started.
 *
 * <p>Every reservation carries a STAMP and every answer must present it, so an SDK listener that arrives after its reservation timed
 * out (or was released by a stop or a page start) can neither take the slot of a newer reservation nor publish its report: {@link #fulfil} refuses it
 * and the caller discards that report. Handles are {@code cr-<n>}, numbered from 1 for the life of the process, never reused. The
 * scheduler is the caller's; nothing in here blocks, and the callbacks run outside the monitor.
 */
final class CreatedReports {
    /** What {@link #reserve} answers when a report is reserved or held. */
    static final int BUSY = 0;
    /** What {@link #reserve} answers for a request over the rate limit. */
    static final int RATE_LIMITED = -1;

    /** At most this many created reports may be started in {@link #RATE_WINDOW_MS}. */
    static final int RATE_LIMIT = 6;
    static final long RATE_WINDOW_MS = 60_000L;

    /** Milliseconds on a monotonic clock; a seam for tests. */
    interface Clock {
        long nowMs();
    }

    /** Called outside the monitor, on the scheduler's thread, when a held report reaches its time to live (it was removed already). */
    interface Expiry {
        void expired(Report report);
    }

    /** Mutual exclusion of the operations on the held report; here because the registry outlives a re-created plugin. */
    final Object opLock = new Object();

    volatile Clock clock = () -> System.nanoTime() / 1_000_000L;

    /** When each recent reservation was made, oldest first; guarded by this. */
    private final java.util.ArrayDeque<Long> recent = new java.util.ArrayDeque<>();
    private boolean creating;
    private int currentStamp;
    private int nextStamp = 1;
    private Report report;
    private String handle;
    private int next = 1;
    private Runnable cancelTimer;
    /** What answers the caller of the reservation in progress when nothing else will; guarded by this. */
    private Runnable abandon;
    /** How many stops have begun; a reservation remembers the count it was made under. Guarded by this. */
    private int stopSeq;
    private int reservedUnderStop;

    /**
     * @return a positive stamp {@link #fulfil} must present, {@link #BUSY}, or {@link #RATE_LIMITED}. {@code onTimeout} runs (outside the
     *         monitor) when the SDK has not answered within {@code createTimeoutMs}; the reservation is then released.
     */
    int reserve(final BridgeOps.Scheduler scheduler, final long createTimeoutMs, final Runnable onTimeout) {
        synchronized (this) {
            if (creating || report != null) {
                return BUSY;
            }
            final long now = clock.nowMs();
            while (!recent.isEmpty() && now - recent.peekFirst() >= RATE_WINDOW_MS) {
                recent.pollFirst();
            }
            if (recent.size() >= RATE_LIMIT) {
                return RATE_LIMITED;
            }
            recent.addLast(now);
            creating = true;
            final int stamp = nextStamp;
            nextStamp = nextStamp == Integer.MAX_VALUE ? 1 : nextStamp + 1;
            currentStamp = stamp;
            abandon = onTimeout;
            reservedUnderStop = stopSeq;
            try {
                cancelTimer = scheduler.schedule(() -> {
                final boolean timedOut;
                synchronized (CreatedReports.this) {
                    timedOut = creating && currentStamp == stamp;
                    if (timedOut) {
                        creating = false;
                        currentStamp = 0;
                        cancelTimer = null;
                        abandon = null;
                    }
                }
                if (timedOut) {
                    onTimeout.run();
                }
                }, createTimeoutMs);
            } catch (final Throwable t) {
                // A scheduler that refuses leaves nothing reserved.
                creating = false;
                currentStamp = 0;
                abandon = null;
                recent.pollLast();
                throw t;
            }
            return stamp;
        }
    }

    /**
     * Ends the reservation {@code stamp} names. A report gets {@code cr-<n>} and is held for {@code ttlMs}; null frees the slot. A stamp
     * that is not the current one (timed out, released, or a second answer) changes nothing and returns null: the caller then discards
     * {@code created}.
     */
    String fulfil(final int stamp, final Report created, final long ttlMs, final BridgeOps.Scheduler scheduler, final Expiry expiry) {
        synchronized (this) {
            if (!creating || stamp == 0 || stamp != currentStamp) {
                return null;
            }
            cancelTimerLocked();
            creating = false;
            currentStamp = 0;
            abandon = null;
            if (created == null) {
                return null;
            }
            final String minted = "cr-" + next;
            // Scheduled before anything is held: a scheduler that refuses must not leave a report with no time to live.
            cancelTimer = scheduler.schedule(() -> {
                final Report gone = take(minted);
                if (gone != null) {
                    expiry.expired(gone);
                }
            }, ttlMs);
            next++;
            handle = minted;
            report = created;
            return minted;
        }
    }

    /** The held report the handle names, or null (unknown, expired, taken, released). */
    synchronized Report get(final String handleId) {
        return report != null && handleId != null && handleId.equals(handle) ? report : null;
    }

    /** Removes the report and frees the slot. An unknown handle removes nothing. */
    synchronized Report take(final String handleId) {
        final Report held = get(handleId);
        if (held == null) {
            return null;
        }
        cancelTimerLocked();
        report = null;
        handle = null;
        return held;
    }

    /**
     * Drops what is reserved or held (a stop of the SDK, a page reload); every stamp issued so far fails {@link #fulfil}. A reservation
     * still waiting for the SDK is answered at once (its {@code onTimeout} runs, outside the monitor) because its deadline is cancelled
     * with it and the SDK may never answer. Returns the held report, or null.
     */
    Report release() {
        return release(Integer.MAX_VALUE);
    }

    /** A stop begins: what is reserved or held now belongs to a run that is ending. @return the number to hand to {@link #release(int)} when the stop answers. */
    synchronized int beginStop() {
        stopSeq = stopSeq == Integer.MAX_VALUE ? 1 : stopSeq + 1;
        return stopSeq;
    }

    /**
     * Like {@link #release()}, but a reservation or report made after a later stop began (so not under stop {@code upToStop} or an earlier one)
     * belongs to a newer run and is left alone: a stop's late answer cannot end the next run's report.
     */
    Report release(final int upToStop) {
        final Report held;
        final Runnable answer;
        synchronized (this) {
            if ((creating || report != null) && reservedUnderStop > upToStop) {
                return null;
            }
            cancelTimerLocked();
            held = report;
            answer = creating ? abandon : null;
            creating = false;
            currentStamp = 0;
            abandon = null;
            report = null;
            handle = null;
        }
        if (answer != null) {
            answer.run();
        }
        return held;
    }

    /**
     * Ends the reservation {@code stamp} names when it is still waiting for the SDK (the plugin instance that asked is gone): its caller
     * is answered at once and the SDK's late report is refused by {@link #fulfil}. A stamp that is not the current reservation (answered,
     * timed out, released, or 0) changes nothing, and a held report is not touched.
     */
    void releaseReservation(final int stamp) {
        final Runnable answer;
        synchronized (this) {
            if (stamp <= 0 || !creating || stamp != currentStamp) {
                return;
            }
            cancelTimerLocked();
            answer = abandon;
            creating = false;
            currentStamp = 0;
            abandon = null;
        }
        if (answer != null) {
            answer.run();
        }
    }

    private void cancelTimerLocked() {
        final Runnable cancel = cancelTimer;
        cancelTimer = null;
        if (cancel != null) {
            try {
                cancel.run();
            } catch (final Throwable t) {
                // A timer that cannot be cancelled fires into a stale stamp or handle and does nothing.
                Diag.failure("createdReportTimer", t.getClass());
            }
        }
    }
}
