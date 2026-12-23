package com.bugsee.capacitor;

/**
 * Which phases the app's JS report handler has (A50), and whether the page that set them is still the current one. Process-wide, outside the
 * plugin instance, like the rest of {@link WrapperRuntime}.
 *
 * <p>The phases are also kept in the app's preferences through a {@link Marker}, so a report made before JS is up (a host that launches the SDK
 * natively) still finds out that a handler existed in the run before and is stripped instead of passed through. A JS {@code launch()} that comes
 * after no {@code setReportHandler} of the current page clears them: JS had its chance to set the handler, so a handler the app has since removed
 * stops stripping.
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
    private boolean touched;

    /** Binds the preferences (the early provider has a Context) and, unless JS has already set something, reads the phases of the run before. */
    synchronized void attach(final Marker next) {
        marker = next == null ? NONE : next;
        if (!touched) {
            phases = read(marker);
        }
    }

    synchronized void set(final int mask, final int page) {
        touched = true;
        phases = mask;
        registeredPage = page;
        write(mask);
    }

    /** A JS {@code launch}: when this page did not set a handler, none is wanted. */
    synchronized void jsLaunch(final int page) {
        if (registeredPage != page && phases != 0) {
            phases = 0;
            write(0);
        }
        touched = true;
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

    private void write(final int mask) {
        try {
            marker.save(mask);
        } catch (final Throwable t) {
            Diag.failure("reportHandler.marker", t.getClass());
        }
    }
}
