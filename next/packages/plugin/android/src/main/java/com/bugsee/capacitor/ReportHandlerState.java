package com.bugsee.capacitor;

/**
 * Which phases the app's JS report handler has (A52), and whether the page that set them is still the current one. Process-wide, outside the
 * plugin instance, like the rest of {@link WrapperRuntime}.
 *
 * <p>The phases are also kept in the app's preferences through a {@link Marker}, so a report made before JS is up (a host that launches the SDK
 * natively) still finds out that a handler existed in the run before and is stripped instead of passed through. A JS {@code launch()} that comes
 * is followed, after a grace, by clearing them when the page did not call {@code setReportHandler} in that time: JS had its chance to set the handler,
 * so a handler the app has since removed stops stripping.
 */
final class ReportHandlerState {
    static final int BEFORE = 1;
    static final int AFTER = 2;

    /** Where the phases outlive the process. Calls are cheap and never throw out of here. */
    interface Marker {
        int load();

        void save(int phases);
    }

    static final Marker NONE = new Marker() {
        @Override
        public int load() {
            return 0;
        }

        @Override
        public void save(final int phases) {
        }
    };

    private Marker marker = NONE;
    private int phases;
    /** The page that last called {@link #set}; 0 when none did in this process. */
    private int registeredPage;
    /** How many times {@link #set} has been called: a later page that set a handler is as good as the one that launched. */
    private int setCount;
    private boolean touched;
    private final Object writeLock = new Object();

    /**
     * Binds the preferences (the early provider has a Context) and, unless JS has already set something, reads the phases of the run before. The
     * file is read before the monitor is taken: the SDK's thread asks for {@link #phases} under it and must never wait for a disk.
     */
    void attach(final Marker next) {
        final Marker bound = next == null ? NONE : next;
        final int saved = read(bound);
        synchronized (this) {
            marker = bound;
            if (!touched) {
                phases = saved;
            }
        }
    }

    void set(final int mask, final int page) {
        final Marker bound;
        synchronized (this) {
            touched = true;
            phases = mask;
            registeredPage = page;
            setCount++;
            bound = marker;
        }
        write(bound);
    }

    /**
     * The grace after a JS {@code launch} has ended: when no page set a handler in that time (neither the page that launched, as before the launch
     * or since, nor a page it was reloaded into), none is wanted: the app has since removed it. Until then the phases of the run before stay, so
     * a report made while the page is still setting its handler is stripped.
     *
     * @param setsAtLaunch {@link #setCount()} when the launch was made
     */
    void clearUnless(final int page, final int setsAtLaunch) {
        final Marker bound;
        synchronized (this) {
            touched = true;
            if (registeredPage == page || setCount != setsAtLaunch || phases == 0) {
                return;
            }
            phases = 0;
            bound = marker;
        }
        write(bound);
    }

    synchronized int setCount() {
        return setCount;
    }

    synchronized int phases() {
        return phases;
    }

    /** Whether the handler was set by the page that is current now. */
    synchronized boolean registeredOn(final int page) {
        return registeredPage != 0 && registeredPage == page;
    }

    private static int read(final Marker marker) {
        try {
            return marker.load() & (BEFORE | AFTER);
        } catch (final Throwable t) {
            Diag.failure("reportHandler.marker", t.getClass());
            return 0;
        }
    }

    /** Writes what the phases are now, outside the monitor; two writes cannot interleave, and the later one always carries the newest value. */
    private void write(final Marker bound) {
        synchronized (writeLock) {
            try {
                bound.save(phases());
            } catch (final Throwable t) {
                Diag.failure("reportHandler.marker", t.getClass());
            }
        }
    }
}
