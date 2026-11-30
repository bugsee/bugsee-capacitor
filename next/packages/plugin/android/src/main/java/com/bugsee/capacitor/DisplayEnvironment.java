package com.bugsee.capacitor;

/**
 * What the secure-rectangle provider needs from the device. It may be called from any thread,
 * so implementations must be cheap, must not block, and must NOT touch views or display services
 * (amendments A9, A19): everything here is a SAMPLE taken on the UI thread and read from a
 * volatile snapshot. Any failure is reported as "unknown" (null), never thrown: the provider then
 * fails closed.
 */
interface DisplayEnvironment {
    /** The latest UI-thread sample of a bound surface. Immutable. */
    final class SurfaceSample {
        final int x;
        final int y;
        final int display;
        /** Real size of that display in physical pixels, sampled with the origin. */
        final int width;
        final int height;
        /** Display density (physical pixels per dp) sampled with the origin; used to cross-check JS's dpr. */
        final double density;

        SurfaceSample(final int x, final int y, final int display, final int width, final int height, final double density) {
            this.x = x;
            this.y = y;
            this.display = display;
            this.width = width;
            this.height = height;
            this.density = density;
        }
    }

    /**
     * The latest sample of a bound surface; null when the surface is unbound, detached, or never
     * sampled (UNKNOWN origin).
     */
    SurfaceSample surfaceSample(String surface);

    /**
     * Asks for a fresh sample on the UI thread (throttled by the implementation). Called from
     * every pull, so a window move that triggers no layout (freeform, DeX) is bounded to one pull.
     */
    void requestResample();
}
