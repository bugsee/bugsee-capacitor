package com.bugsee.capacitor;

import com.bugsee.library.contracts.internal.BugseeWrapper;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * Secure-rectangle state and provider (amendments A5, A8, A9, A10, A19, A21).
 * Lives outside the wrapper object.
 *
 * <ul>
 *   <li>JS publishes, per surface, rectangles in CSS pixels relative to that surface's viewport
 *       origin (right and bottom exclusive) together with {@code dpr} and {@code viewportScale}.
 *       Each publish replaces that surface's lane as an immutable value. Which publishes are
 *       acceptable (page token) is decided by the caller, {@link BridgeOps}; this class has no
 *       notion of claims or epochs. The JS display number is ignored: the display comes from the
 *       bound view's sample.</li>
 *   <li>{@link #serve(int)} may be called from any thread. It reads the latest UI-thread
 *       SAMPLE of the surface (origin, display, display size, density), converts each rectangle
 *       with {@code px = css x dpr + origin} BEFORE rounding outward (floor l/t, ceil r/b), and
 *       clamps to the display. Every pull also asks the environment for a throttled re-sample.</li>
 *   <li>FAIL CLOSED (one display-bounds rectangle, or {@link #FALLBACK_EXTENT} square when the
 *       display size is unknown, zero or negative): a lane marked unknown (page start, renderer
 *       loss, stale publish), without a sample (unbound, detached, never sampled), with a missing
 *       or non-positive dpr, a dpr that differs from the sampled density by more than
 *       {@link #DENSITY_TOLERANCE}, or a viewportScale other than 1. A lane with no rectangles
 *       and no unknown mark contributes nothing. A lane with an unknown display is served on
 *       every display.</li>
 *   <li>The version is per display, derived from what is SERVED, and never 0.</li>
 *   <li>Served buffers are fresh copies of an immutable snapshot.</li>
 *   <li>INTEGRATORS: a non-main surface is never bound to a view in this package (only "main" is),
 *       so it has no origin sample and ALWAYS serves the {@link #FALLBACK_EXTENT} square:
 *       publishing a secure region on a second web view or a modal
 *       blacks out the whole display. Binding such a surface needs an {@code AndroidDisplayEnvironment.bindSurface}
 *       call by its owner.</li>
 *   <li>Non-main surfaces beyond {@link #MAX_LANES} are served as one fail-closed rectangle
 *       (overflow), never as nothing; the main surface is exempt from the cap.</li>
 * </ul>
 */
final class SecureRectangleStore {
    /** Display-bounds fallback when the display itself cannot be measured. */
    static final int FALLBACK_EXTENT = 1 << 24;
    static final int MAX_RECTS_PER_PUBLISH = 4096;
    static final int MAX_LANES = 16;
    /** The Capacitor WebView that hosts the app (A5). Never affected by the lane cap. */
    static final String MAIN_SURFACE = "main";

    enum PublishResult { ACCEPTED, STALE }
    static final int MAX_OVERFLOW_TRACKED = 64;
    /**
     * dpr may differ from the sampled display density by at most this fraction (A21). Both normally
     * come from the same source, so nothing is padded. A customer who overrides the density (for
     * example a per-app display-size setting that the WebView does not follow) makes the main
     * surface fail closed: that is deliberate and must be documented for customers.
     */
    static final double DENSITY_TOLERANCE = 0.005;
    /** Tolerance for "viewportScale == 1" (A8): float noise only, so any real zoom fails closed. */
    static final double SCALE_EPSILON = 1e-6;

    /** One surface. Immutable. {@code css} is flat [l, t, r, b, ...]. */
    static final class Lane {
        final String surface;
        final double[] css;
        final double dpr;
        final double viewportScale;
        final boolean unknown;

        Lane(final String surface, final double[] css, final double dpr, final double viewportScale, final boolean unknown) {
            this.surface = surface;
            this.css = css;
            this.dpr = dpr;
            this.viewportScale = viewportScale;
            this.unknown = unknown;
        }
    }

    /**
     * Everything {@link #computeBody} reads, as ONE immutable value behind one volatile, so a pull never
     * combines the lane map of one write with the overflow flag of another. Written only under {@link #writeLock}.
     */
    private static final class State {
        static final State EMPTY = new State(Collections.<String, Lane>emptyMap(), false, null);

        final Map<String, Lane> lanes;
        final boolean overflowing;
        /** See {@link #carryOverMain}; null when there is none. */
        final Lane carryOver;

        State(final Map<String, Lane> lanes, final boolean overflowing, final Lane carryOver) {
            this.lanes = lanes;
            this.overflowing = overflowing;
            this.carryOver = carryOver;
        }

        State withLanes(final Map<String, Lane> next) {
            return new State(Collections.unmodifiableMap(next), overflowing, carryOver);
        }

        State withOverflowing(final boolean value) {
            return new State(lanes, value, carryOver);
        }

        State withCarryOver(final Lane value) {
            return new State(lanes, overflowing, value);
        }
    }

    private static final class Served {
        final int version;
        final int[] body;

        Served(final int version, final int[] body) {
            this.version = version;
            this.body = body;
        }
    }

    private final DisplayEnvironment environment;
    private final Object writeLock = new Object();
    /** Page generation (A21, A24): starts at 1; guarded by {@link #writeLock} together with every lane write. */
    private int page = 1;
    /** Test seam: runs inside the lock right after the page check and before the write. Null in production. */
    volatile Runnable afterPageCheckHook;
    private volatile State state = State.EMPTY;
    /** Surfaces that did not fit under the lane cap: served as one fail-closed rectangle, never as nothing. */
    private final java.util.Set<String> overflow = new java.util.LinkedHashSet<>();
    /** Set when a surface was accepted at the cap without its name being stored: the overflow set alone cannot tell it is gone. */
    private boolean saturated;
    private final Object serveLock = new Object();
    private final Map<Integer, Served> served = new HashMap<>();

    SecureRectangleStore(final DisplayEnvironment environment) {
        this.environment = environment;
    }

    /**
     * Replaces the surface's lane. {@code css} is a flat, finite [l,t,r,b,...] array (copied);
     * {@code dpr} and {@code viewportScale} may be NaN when JS did not send them (then the lane
     * fails closed). A new non-main surface beyond {@link #MAX_LANES} is remembered as overflow and
     * served as ONE fail-closed rectangle; the main surface is never counted against the cap.
     */
    PublishResult publish(final long publishPage, final String surface, final double dpr,
                          final double viewportScale, final double[] css) {
        synchronized (writeLock) {
            if (publishPage != page) {
                // A24: a stale publish stores nothing and never creates a lane or an overflow entry;
                // it only leaves the main surface unknown.
                if (MAIN_SURFACE.equals(surface)) {
                    markUnknownLocked(surface);
                }
                return PublishResult.STALE;
            }
            final Runnable hook = afterPageCheckHook;
            if (hook != null) {
                hook.run();
            }
            final State current = state;
            if (!MAIN_SURFACE.equals(surface) && !current.lanes.containsKey(surface) && otherLanes(current.lanes) >= MAX_LANES) {
                if (overflow.size() < MAX_OVERFLOW_TRACKED) {
                    overflow.add(surface);
                } else if (!overflow.contains(surface)) {
                    saturated = true;
                }
                state = current.withOverflowing(true);
                return PublishResult.ACCEPTED;
            }
            overflow.remove(surface);
            final Map<String, Lane> next = new TreeMap<>(current.lanes);
            next.put(surface, new Lane(surface, css.clone(), dpr, viewportScale, false));
            state = current.withLanes(next).withOverflowing(saturated || !overflow.isEmpty());
            return PublishResult.ACCEPTED;
        }
    }

    /**
     * An INVALID publish whose surface and page could be read (the caller's fail-closed duty): the
     * rectangles of the surface's previous lane must not stay in force as if current. The main
     * surface becomes unknown (one display-bounds rectangle until a valid publish arrives); an
     * existing non-main lane is marked unknown too. Nothing is created for a non-main surface that
     * has no lane (A24: junk names must not exhaust the cap), and the page number is not required
     * to be current: an old page's malformed publish can only make things MORE closed.
     */
    void failClosedAfterInvalid(final long publishPage, final String surface) {
        synchronized (writeLock) {
            if (MAIN_SURFACE.equals(surface) || state.lanes.containsKey(surface)) {
                markUnknownLocked(surface);
            }
        }
    }

    /** The current page generation. */
    int page() {
        synchronized (writeLock) {
            return page;
        }
    }

    /**
     * A page start or renderer loss (A21, A22, A24), ONE atomic step under the same lock as
     * {@link #publish}: bump the generation, drop every non-main lane and the overflow set, and mark
     * main unknown. A publish therefore either completes before this (and is wiped by it) or sees
     * the new generation and is stale; an old page's rectangles can never be stored with the
     * unknown mark cleared.
     *
     * @return the new generation
     */
    int startNewPage() {
        return startNewPage(false);
    }

    /**
     * As {@link #startNewPage()}; with {@code keepCarryOver} a commit-mode copy of the old document's main lane (see {@link #carryOverMain})
     * survives the bump: the old document is still painted until its navigation commits, so a bump that is not that commit (a hold given up
     * meanwhile) must not unmask it.
     */
    int startNewPage(final boolean keepCarryOver) {
        synchronized (writeLock) {
            page++;
            final Map<String, Lane> next = new TreeMap<>();
            next.put(MAIN_SURFACE, new Lane(MAIN_SURFACE, new double[0], Double.NaN, Double.NaN, true));
            overflow.clear();
            saturated = false;
            state = new State(Collections.unmodifiableMap(next), false, keepCarryOver ? state.carryOver : null);
            return page;
        }
    }

    /**
     * A25, commit mode: a navigation started and the old document is still shown. Keeps serving a copy of
     * main's current lane, in addition to the live lanes, until the next {@link #startNewPage} (the commit)
     * or {@link #dropMainCarryOver}. A second start before that keeps the first copy (the old frame is
     * still the one painted). The old document stays painted until the new one commits, but the new
     * document's script can publish (with the still-current token) before that; the copy keeps the old
     * rectangles masked meanwhile. Extra masking only.
     */
    void carryOverMain() {
        synchronized (writeLock) {
            final State current = state;
            if (current.carryOver == null) {
                state = current.withCarryOver(current.lanes.get(MAIN_SURFACE));
            }
        }
    }

    /** The navigation ended without a commit: the copy taken by {@link #carryOverMain} is no longer needed. */
    void dropMainCarryOver() {
        synchronized (writeLock) {
            state = state.withCarryOver(null);
        }
    }

    private static int otherLanes(final Map<String, Lane> lanes) {
        int n = 0;
        for (final String key : lanes.keySet()) {
            if (!MAIN_SURFACE.equals(key)) {
                n++;
            }
        }
        return n;
    }

    /**
     * Forgets the surface's lane. The {@code main} surface hosts the app and a release carries no page token, so a late release from a
     * previous page must not leave the current page uncovered: main becomes UNKNOWN (display bounds) until its next accepted publish.
     */
    void release(final String surface) {
        release(surface, null);
    }

    /**
     * As {@link #release(String)}, for a release issued under {@code issuedPage}: a NON-main release from an older page is ignored (checked
     * under the same lock that bumps the generation; the old page's lanes are gone already and the name may now belong to the current page).
     * {@code null} means the caller sent no page: plain behaviour.
     */
    void release(final String surface, final Long issuedPage) {
        synchronized (writeLock) {
            if (!MAIN_SURFACE.equals(surface) && issuedPage != null && issuedPage != (long) page) {
                return;
            }
            if (MAIN_SURFACE.equals(surface)) {
                markUnknownLocked(surface);
                return;
            }
            overflow.remove(surface);
            State next = state.withOverflowing(saturated || !overflow.isEmpty());
            if (next.lanes.containsKey(surface)) {
                final Map<String, Lane> lanes = new TreeMap<>(next.lanes);
                lanes.remove(surface);
                next = next.withLanes(lanes);
            }
            state = next;
        }
    }

    /**
     * Page navigation, renderer loss or a stale publish (A10, A21): the surface is UNKNOWN (served as
     * a display-bounds rectangle) until its next accepted publish. Creates the lane when there is
     * none yet, so a page that has not published anything is also covered.
     */
    void markUnknown(final String surface) {
        synchronized (writeLock) {
            markUnknownLocked(surface);
        }
    }

    private void markUnknownLocked(final String surface) {
        final State current = state;
        final Map<String, Lane> next = new TreeMap<>(current.lanes);
        next.put(surface, new Lane(surface, new double[0], Double.NaN, Double.NaN, true));
        state = current.withLanes(next);
    }

    int laneCount() {
        return state.lanes.size();
    }

    /**
     * The SDK pull. Returns {@code [version, count, l, t, r, b, ...]}. Never throws: anything that
     * goes wrong while measuring makes the affected lane fail closed.
     */
    int[] serve(final int display) {
        try {
            environment.requestResample();
        } catch (final Throwable t) {
            Diag.failure("secureRectangles.resample", t.getClass());
        }
        synchronized (serveLock) {
            // Computed under the lock so versions follow compute order: an overlapping pull can never commit
            // an older body under a higher version. Measuring only reads the environment's volatile samples.
            final int[] body = computeBody(display);
            final Served last = served.get(display);
            if (last != null && Arrays.equals(last.body, body)) {
                return withVersion(last.version, last.body);
            }
            final int version = nextVersion(last == null ? BugseeWrapper.SECURE_RECTANGLES_VERSION_UNKNOWN : last.version);
            served.put(display, new Served(version, body));
            return withVersion(version, body);
        }
    }

    /** The next version after {@code previous}: always >= 1, so it never lands on "unknown" (0) even after wrap-around. */
    static int nextVersion(final int previous) {
        final int next = previous + 1;
        return next <= BugseeWrapper.SECURE_RECTANGLES_VERSION_UNKNOWN ? 1 : next;
    }

    // body = [count, l, t, r, b, ...]
    private int[] computeBody(final int display) {
        final List<int[]> out = new ArrayList<>();
        final State current = state; // read ONCE: lanes, overflow and the carried-over copy belong together
        for (final Lane lane : current.lanes.values()) {
            serveLane(lane, display, out);
        }
        final Lane copy = current.carryOver;
        if (copy != null && copy != current.lanes.get(MAIN_SURFACE)) { // not yet replaced: already served above
            serveLane(copy, display, out);
        }
        if (current.overflowing) {
            out.add(failClosed(null)); // surfaces beyond the cap: one fail-closed rectangle
        }
        final int[] body = new int[1 + out.size() * 4];
        body[0] = out.size();
        for (int i = 0; i < out.size(); i++) {
            System.arraycopy(out.get(i), 0, body, 1 + i * 4, 4);
        }
        return body;
    }

    private void serveLane(final Lane lane, final int display, final List<int[]> out) {
        if (lane.css.length == 0 && !lane.unknown) {
            return;
        }
        try {
            final DisplayEnvironment.SurfaceSample sample = environment.surfaceSample(lane.surface);
            if (sample != null && sample.display != display) {
                return; // this lane lives on another display
            }
            appendLane(lane, sample, out);
        } catch (final Throwable t) {
            Diag.failure("secureRectangles.lane", t.getClass());
            out.add(failClosed(null));
        }
    }

    private static void appendLane(final Lane lane, final DisplayEnvironment.SurfaceSample sample, final List<int[]> out) {
        if (lane.unknown || sample == null) {
            out.add(failClosed(sample));
            return;
        }
        final double dpr = lane.dpr;
        final boolean scaleOk = !Double.isNaN(dpr) && !Double.isInfinite(dpr) && dpr > 0.0
                && !Double.isNaN(lane.viewportScale) && Math.abs(lane.viewportScale - 1.0) <= SCALE_EPSILON
                && sample.density > 0.0 && !Double.isNaN(sample.density)
                && Math.abs(dpr - sample.density) <= DENSITY_TOLERANCE * sample.density;
        if (!scaleOk || sample.width <= 0 || sample.height <= 0) {
            out.add(failClosed(sample));
            return;
        }
        for (int i = 0; i + 3 < lane.css.length; i += 4) {
            final int[] rect = convert(lane.css[i], lane.css[i + 1], lane.css[i + 2], lane.css[i + 3],
                    dpr, sample.x, sample.y, sample.width, sample.height);
            if (rect != null) {
                out.add(rect);
            }
        }
    }

    /**
     * CSS pixels to display pixels: scale, add the origin, THEN round outward (floor l/t, ceil
     * r/b), then clamp to [0, width] x [0, height]. Null when empty after clamping.
     */
    static int[] convert(final double l, final double t, final double r, final double b,
                         final double scale, final int originX, final int originY,
                         final int width, final int height) {
        final double left = Math.floor(l * scale + originX);
        final double top = Math.floor(t * scale + originY);
        final double right = Math.ceil(r * scale + originX);
        final double bottom = Math.ceil(b * scale + originY);
        final double cl = Math.max(0.0, Math.min(left, width));
        final double ct = Math.max(0.0, Math.min(top, height));
        final double cr = Math.max(0.0, Math.min(right, width));
        final double cb = Math.max(0.0, Math.min(bottom, height));
        if (!(cr > cl) || !(cb > ct)) {
            return null;
        }
        return new int[] {(int) cl, (int) ct, (int) cr, (int) cb};
    }

    /** One display-bounds rectangle; the fallback extent when the display size is unknown or not positive. */
    private static int[] failClosed(final DisplayEnvironment.SurfaceSample sample) {
        return sample == null || sample.width <= 0 || sample.height <= 0
                ? new int[] {0, 0, FALLBACK_EXTENT, FALLBACK_EXTENT}
                : new int[] {0, 0, sample.width, sample.height};
    }

    private static int[] withVersion(final int version, final int[] body) {
        final int[] buffer = new int[1 + body.length];
        buffer[0] = version;
        System.arraycopy(body, 0, buffer, 1, body.length);
        return buffer;
    }
}
