package com.bugsee.capacitor;

import com.bugsee.capacitor.TestSupport.FakeEnv;

import org.junit.Before;
import org.junit.Test;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotSame;
import static org.junit.Assert.assertTrue;

public class SecureRectangleStoreTest {
    private FakeEnv env;
    private SecureRectangleStore store;

    @Before
    public void setUp() {
        env = new FakeEnv();
        store = new SecureRectangleStore(env);
    }

    /** Publishes; the sampled display density follows a sane dpr so the density cross-check passes. */
    private void pub(final String surface, final double dpr, final double vs, final double... css) {
        if (dpr > 0 && !Double.isInfinite(dpr) && env.sample != null) {
            env.density(dpr);
        }
        store.publish(store.page(), surface, dpr, vs, css);
    }

    private static int[] body(final int[] buffer) {
        final int[] out = new int[buffer.length - 1];
        System.arraycopy(buffer, 1, out, 0, out.length);
        return out;
    }

    @Test
    public void convertsWithDprBeforeRoundingOutward() {
        pub("main", 2.625, 1, 10.1, 20.3, 30.7, 40.9);
        // floor(26.5125)=26, floor(53.2875)=53, ceil(80.5875)=81, ceil(107.3625)=108.
        // Rounding the CSS values first and then scaling would give top 52: that is the bug this guards.
        assertArrayEquals(new int[] {1, 26, 53, 81, 108}, body(store.serve(0)));
    }

    @Test
    public void scaleIsTheDprJsSentNotAnAssumedDensity() {
        pub("main", 1.0, 1, 10, 10, 20, 20);
        assertArrayEquals(new int[] {1, 10, 10, 20, 20}, body(store.serve(0)));
        pub("main", 3.0, 1, 10, 10, 20, 20);
        assertArrayEquals(new int[] {1, 30, 30, 60, 60}, body(store.serve(0)));
    }

    @Test
    public void missingNonPositiveOrNonFiniteDprFailsClosed() {
        for (final double dpr : new double[] {Double.NaN, 0.0, -2.0, Double.POSITIVE_INFINITY}) {
            pub("main", dpr, 1, 1, 1, 2, 2);
            assertArrayEquals("dpr " + dpr, new int[] {1, 0, 0, 1000, 2000}, body(store.serve(0)));
        }
    }

    @Test
    public void viewportScaleOtherThanOneOrMissingFailsClosed() {
        pub("main", 2, 1.5, 1, 1, 2, 2);
        assertArrayEquals(new int[] {1, 0, 0, 1000, 2000}, body(store.serve(0)));
        pub("main", 2, 0.5, 1, 1, 2, 2);
        assertArrayEquals(new int[] {1, 0, 0, 1000, 2000}, body(store.serve(0)));
        pub("main", 2, Double.NaN, 1, 1, 2, 2);
        assertArrayEquals(new int[] {1, 0, 0, 1000, 2000}, body(store.serve(0)));
        pub("main", 2, 1.0, 1, 1, 2, 2); // back to a good publish
        assertArrayEquals(new int[] {1, 2, 2, 4, 4}, body(store.serve(0)));
        pub("main", 2, 1.0 + 1e-7, 1, 1, 2, 2); // float noise around 1 is not a zoom (A8: within 1e-6)
        assertArrayEquals(new int[] {1, 2, 2, 4, 4}, body(store.serve(0)));
    }

    @Test
    public void aViewportScaleJustAboveOneFailsClosed() {
        for (final double vs : new double[] {1.0005, 0.9995, 1.0 + 2e-6}) {
            pub("main", 2, vs, 1, 1, 2, 2);
            assertArrayEquals("viewportScale " + vs, new int[] {1, 0, 0, 1000, 2000}, body(store.serve(0)));
        }
        pub("main", 2, 1.0, 1, 1, 2, 2);
        assertArrayEquals(new int[] {1, 2, 2, 4, 4}, body(store.serve(0)));
    }

    @Test
    public void originIsTheLatestSampleAndAddedBeforeRounding() {
        env.origin(0, 0);
        pub("main", 1.5, 1, 1, 1, 3, 3);
        assertArrayEquals(new int[] {1, 1, 1, 5, 5}, body(store.serve(0)));
        env.origin(100, 50); // the UI thread sampled a move; no publish happened
        assertArrayEquals(new int[] {1, 101, 51, 105, 55}, body(store.serve(0)));
    }

    @Test
    public void theSdkPullNeverTouchesAViewOnlyTheSample() {
        // The environment contract has no View in it: serve() reads surfaceSample() and displayBounds() only.
        for (final java.lang.reflect.Method m : DisplayEnvironment.class.getDeclaredMethods()) {
            for (final Class<?> p : m.getParameterTypes()) {
                assertTrue(m.getName(), !android.view.View.class.isAssignableFrom(p));
            }
            assertTrue(m.getName(), !android.view.View.class.isAssignableFrom(m.getReturnType()));
        }
    }

    @Test
    public void noSampleMeansUnknownOriginAndFailsClosed() {
        env.sample = null; // unbound, detached or never sampled
        pub("main", 2, 1, 1, 1, 2, 2);
        final int[] big = {1, 0, 0, SecureRectangleStore.FALLBACK_EXTENT, SecureRectangleStore.FALLBACK_EXTENT};
        assertArrayEquals(big, body(store.serve(0)));
        assertArrayEquals("an unknown display is served on every display", big, body(store.serve(1)));
    }

    @Test
    public void aLaneOnAnotherDisplayIsNotServedHere() {
        env.sample = new DisplayEnvironment.SurfaceSample(0, 0, 1, 1000, 2000, 1.0);
        pub("main", 1, 1, 1, 1, 5, 5);
        assertArrayEquals(new int[] {0}, body(store.serve(0)));
        assertArrayEquals(new int[] {1, 1, 1, 5, 5}, body(store.serve(1)));
    }

    @Test
    public void theJsDisplayNumberHasNoEffect() {
        // publish() has no display parameter at all: the display comes from the view sample.
        pub("main", 1, 1, 1, 1, 5, 5);
        assertArrayEquals(new int[] {1, 1, 1, 5, 5}, body(store.serve(0)));
    }

    @Test
    public void clampsToTheDisplayAndDropsEmptyRectangles() {
        env.size(100, 200);
        pub("main", 1, 1,
                -50, -50, 20, 20,
                90, 190, 500, 900,
                300, 300, 400, 400,
                10, 10, 10, 30);
        assertArrayEquals(new int[] {2, 0, 0, 20, 20, 90, 190, 100, 200}, body(store.serve(0)));
    }

    @Test
    public void zeroOrNegativeDisplaySizeFailsClosedInsteadOfMaskingNothing() {
        final int[][] bad = {{0, 0}, {0, 2000}, {1000, 0}, {-1, -1}};
        for (final int[] b : bad) {
            env.size(b[0], b[1]);
            pub("main", 1, 1, 10, 10, 20, 20);
            assertArrayEquals(new int[] {1, 0, 0, SecureRectangleStore.FALLBACK_EXTENT, SecureRectangleStore.FALLBACK_EXTENT},
                    body(store.serve(0)));
        }
    }

    @Test
    public void unknownSampleFallsBackToTheLargeFailClosedRectangle() {
        env.sample = null;
        pub("main", 1, 1, 1, 1, 2, 2);
        assertArrayEquals(new int[] {1, 0, 0, SecureRectangleStore.FALLBACK_EXTENT, SecureRectangleStore.FALLBACK_EXTENT},
                body(store.serve(0)));
    }

    @Test
    public void anExceptionWhileSamplingFailsClosedAndNeverThrows() {
        env.throwOnSample = true;
        pub("main", 1, 1, 1, 1, 2, 2);
        assertArrayEquals(new int[] {1, 0, 0, SecureRectangleStore.FALLBACK_EXTENT, SecureRectangleStore.FALLBACK_EXTENT},
                body(store.serve(0)));
    }

    @Test
    public void aLaneWithNoRectanglesServesNothingEvenWithoutASample() {
        env.sample = null;
        pub("main", 1, 1);
        assertArrayEquals(new int[] {0}, body(store.serve(0)));
    }

    @Test
    public void everyPullRequestsAUiThreadResample() {
        pub("main", 1, 1, 1, 1, 2, 2);
        store.serve(0);
        store.serve(0);
        assertEquals(2, env.resampleRequests);
    }

    @Test
    public void aDprFarFromTheSampledDensityFailsClosed() {
        pub("main", 2, 1, 1, 1, 5, 5);
        env.density(2.0);
        assertArrayEquals(new int[] {1, 2, 2, 10, 10}, body(store.serve(0)));
        env.density(2.009); // within 0.5%
        assertArrayEquals(new int[] {1, 2, 2, 10, 10}, body(store.serve(0)));
        env.density(2.02); // 1%: a density override or odd viewport, fails closed (documented for customers)
        assertArrayEquals(new int[] {1, 0, 0, 1000, 2000}, body(store.serve(0)));
        env.density(3.0); // dpr 2 on a 3.0 display: under-masks, so fail closed
        assertArrayEquals(new int[] {1, 0, 0, 1000, 2000}, body(store.serve(0)));
        env.density(1.0);
        assertArrayEquals(new int[] {1, 0, 0, 1000, 2000}, body(store.serve(0)));
        env.density(0.0); // unknown density
        assertArrayEquals(new int[] {1, 0, 0, 1000, 2000}, body(store.serve(0)));
    }

    // ---- A10: navigation, renderer loss, stale publishes, caps --------------------------------------

    @Test
    public void markUnknownServesTheWholeDisplayUntilTheNextPublish() {
        pub("main", 1, 1, 1, 1, 5, 5);
        assertArrayEquals(new int[] {1, 1, 1, 5, 5}, body(store.serve(0)));
        store.markUnknown("main");
        assertArrayEquals(new int[] {1, 0, 0, 1000, 2000}, body(store.serve(0)));
        pub("main", 1, 1, 1, 1, 5, 5);
        assertArrayEquals(new int[] {1, 1, 1, 5, 5}, body(store.serve(0)));
    }

    @Test
    public void overflowTrackingIsBoundedButStillServedFailClosed() {
        for (int i = 0; i < SecureRectangleStore.MAX_LANES; i++) {
            pub("s" + i, 1, 1);
        }
        for (int i = 0; i < SecureRectangleStore.MAX_OVERFLOW_TRACKED + 50; i++) {
            pub("extra" + i, 1, 1, 1, 1, 2, 2);
        }
        assertArrayEquals(new int[] {1, 0, 0, SecureRectangleStore.FALLBACK_EXTENT, SecureRectangleStore.FALLBACK_EXTENT},
                body(store.serve(0)));
        try {
            final java.lang.reflect.Field f = SecureRectangleStore.class.getDeclaredField("overflow");
            f.setAccessible(true);
            assertEquals(SecureRectangleStore.MAX_OVERFLOW_TRACKED, ((java.util.Set<?>) f.get(store)).size());
        } catch (final ReflectiveOperationException e) {
            throw new AssertionError("overflow field missing");
        }
    }

    @Test
    public void aSurfacePromotedFromOverflowDuringAPullIsNeverServedAsNothing() {
        // The lane map and the overflow flag must be read as ONE snapshot: a surface moving from overflow into a
        // freed regular slot while a pull is in progress must be served by one of the two, never by neither.
        final DisplayEnvironment.SurfaceSample sample = new DisplayEnvironment.SurfaceSample(0, 0, 0, 1000, 2000, 1.0);
        final SecureRectangleStore[] ref = new SecureRectangleStore[1];
        final boolean[] fired = {false};
        final DisplayEnvironment racing = new DisplayEnvironment() {
            @Override
            public SurfaceSample surfaceSample(final String surface) {
                if ("main".equals(surface) && !fired[0]) {
                    fired[0] = true; // runs inside computeBody, after the lanes were read
                    ref[0].release("s0");
                    ref[0].publish(1, "x", 1, 1, new double[] {1, 1, 2, 2});
                }
                return sample;
            }

            @Override
            public void requestResample() {
            }
        };
        final SecureRectangleStore racy = new SecureRectangleStore(racing);
        ref[0] = racy;
        racy.publish(1, "main", 1, 1, new double[] {5, 5, 6, 6});
        for (int i = 0; i < SecureRectangleStore.MAX_LANES; i++) {
            racy.publish(1, "s" + i, 1, 1, new double[0]);
        }
        racy.publish(1, "x", 1, 1, new double[] {1, 1, 2, 2}); // overflows
        final int[] served = body(racy.serve(0));
        assertTrue(fired[0]);
        boolean covered = false;
        for (int i = 1; i + 3 < served.length; i += 4) {
            covered |= served[i] <= 1 && served[i + 1] <= 1 && served[i + 2] >= 2 && served[i + 3] >= 2;
        }
        assertTrue("x is covered in this pull: " + java.util.Arrays.toString(served), covered);
    }

    @Test
    public void overlappingPullsNeverCommitAnOlderBodyUnderAHigherVersion() throws Exception {
        final DisplayEnvironment.SurfaceSample sample = new DisplayEnvironment.SurfaceSample(0, 0, 0, 1000, 2000, 1.0);
        final java.util.concurrent.CountDownLatch aInside = new java.util.concurrent.CountDownLatch(1);
        final java.util.concurrent.CountDownLatch releaseA = new java.util.concurrent.CountDownLatch(1);
        final Thread[] a = new Thread[1];
        final DisplayEnvironment blocking = new DisplayEnvironment() {
            @Override
            public SurfaceSample surfaceSample(final String surface) {
                if (Thread.currentThread() == a[0] && aInside.getCount() > 0) {
                    aInside.countDown(); // A has read the OLD state and is measuring it
                    try {
                        releaseA.await();
                    } catch (final InterruptedException e) {
                        Thread.currentThread().interrupt();
                    }
                }
                return sample;
            }

            @Override
            public void requestResample() {
            }
        };
        final SecureRectangleStore racy = new SecureRectangleStore(blocking);
        racy.publish(1, "main", 1, 1, new double[] {1, 1, 2, 2});
        final int[][] results = new int[2][];
        a[0] = new Thread(() -> results[0] = racy.serve(0));
        a[0].start();
        assertTrue(aInside.await(5, java.util.concurrent.TimeUnit.SECONDS));
        racy.publish(1, "main", 1, 1, new double[] {3, 3, 4, 4});
        final Thread b = new Thread(() -> results[1] = racy.serve(0));
        b.start();
        b.join(500); // without ordering, B commits first here
        releaseA.countDown();
        a[0].join(5000);
        b.join(5000);
        final int[] newest = results[0][0] > results[1][0] ? results[0] : results[1];
        assertArrayEquals("the highest version carries the newest geometry", new int[] {1, 3, 3, 4, 4}, body(newest));
        assertArrayEquals(new int[] {1, 3, 3, 4, 4}, body(racy.serve(0)));
    }

    @Test
    public void releasingTrackedOverflowNamesKeepsFailClosedWhileAnUntrackedSurfaceExists() {
        for (int i = 0; i < SecureRectangleStore.MAX_LANES; i++) {
            pub("s" + i, 1, 1);
        }
        for (int i = 0; i < SecureRectangleStore.MAX_OVERFLOW_TRACKED; i++) {
            pub("extra" + i, 1, 1, 1, 1, 2, 2);
        }
        pub("untracked", 1, 1, 1, 1, 2, 2); // accepted at the cap, its name cannot be stored
        for (int i = 0; i < SecureRectangleStore.MAX_OVERFLOW_TRACKED; i++) {
            store.release("extra" + i);
        }
        assertArrayEquals("the untracked surface is still unprotected: stay fail closed",
                new int[] {1, 0, 0, SecureRectangleStore.FALLBACK_EXTENT, SecureRectangleStore.FALLBACK_EXTENT},
                body(store.serve(0)));
        store.startNewPage();
        pub("main", 1, 1, 1, 1, 5, 5);
        assertArrayEquals("a new page clears the saturation", new int[] {1, 1, 1, 5, 5}, body(store.serve(0)));
    }

    @Test
    public void startNewPageKeepsOnlyAnUnknownMainAndClearsOverflowAndBumpsTheGeneration() {
        pub("main", 1, 1, 1, 1, 5, 5);
        pub("modal", 1, 1, 1, 1, 5, 5);
        for (int i = 0; i < SecureRectangleStore.MAX_LANES; i++) {
            pub("s" + i, 1, 1);
        }
        pub("overflow", 1, 1, 1, 1, 5, 5);
        assertEquals(1, store.page());
        assertEquals(2, store.startNewPage());
        assertEquals(2, store.page());
        assertEquals(1, store.laneCount());
        assertArrayEquals("main is unknown, nothing else is served", new int[] {1, 0, 0, 1000, 2000}, body(store.serve(0)));
    }

    @Test
    public void thePageCheckAndTheWriteAreOneAtomicStep() throws Exception {
        // A page start arriving between the check and the write must wait for the publish, and then wipe it.
        final java.util.concurrent.atomic.AtomicReference<Thread> racer = new java.util.concurrent.atomic.AtomicReference<>();
        store.afterPageCheckHook = () -> {
            final Thread t = new Thread(store::startNewPage);
            racer.set(t);
            t.start();
            try {
                t.join(300);
            } catch (final InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            assertTrue("the page start must be blocked by the publish's lock", t.isAlive());
        };
        assertEquals(SecureRectangleStore.PublishResult.ACCEPTED, store.publish(1, "main", 1, 1, new double[] {1, 1, 5, 5}));
        store.afterPageCheckHook = null;
        racer.get().join();
        assertEquals(2, store.page());
        assertArrayEquals("the old page's rectangles are wiped, main is unknown", new int[] {1, 0, 0, 1000, 2000}, body(store.serve(0)));
    }

    @Test
    public void aStalePublishForANonMainSurfaceStoresNothingAndCreatesNoLaneOrOverflow() throws Exception {
        assertEquals(SecureRectangleStore.PublishResult.STALE, store.publish(9, "junk", 1, 1, new double[] {1, 1, 5, 5}));
        assertEquals(0, store.laneCount());
        assertArrayEquals(new int[] {0}, body(store.serve(0)));
        for (int i = 0; i < SecureRectangleStore.MAX_LANES; i++) {
            pub("s" + i, 1, 1);
        }
        assertEquals(SecureRectangleStore.PublishResult.STALE, store.publish(9, "junk2", 1, 1, new double[] {1, 1, 5, 5}));
        assertEquals(SecureRectangleStore.MAX_LANES, store.laneCount());
        final java.lang.reflect.Field f = SecureRectangleStore.class.getDeclaredField("overflow");
        f.setAccessible(true);
        assertEquals(0, ((java.util.Set<?>) f.get(store)).size());
        assertEquals("no overflow rectangle either", 0, store.serve(0)[1]);
    }

    @Test
    public void aStalePublishForMainOnlyMarksItUnknown() {
        pub("main", 1, 1, 1, 1, 5, 5);
        assertEquals(SecureRectangleStore.PublishResult.STALE, store.publish(9, "main", 1, 1, new double[] {7, 7, 9, 9}));
        assertArrayEquals(new int[] {1, 0, 0, 1000, 2000}, body(store.serve(0)));
    }

    @Test
    public void markUnknownCoversASurfaceThatNeverPublished() {
        store.markUnknown("main");
        assertArrayEquals(new int[] {1, 0, 0, 1000, 2000}, body(store.serve(0)));
    }

    @Test
    public void surfacesBeyondTheCapAreServedFailClosedNeverAsNothing() {
        for (int i = 0; i < SecureRectangleStore.MAX_LANES; i++) {
            pub("s" + i, 1, 1);
        }
        assertEquals(0, store.serve(0)[1]);
        pub("overflow", 1, 1, 1, 1, 2, 2);
        assertArrayEquals("an overflow surface is one fail-closed rectangle", new int[] {1, 0, 0, SecureRectangleStore.FALLBACK_EXTENT,
                SecureRectangleStore.FALLBACK_EXTENT}, body(store.serve(0)));
        store.release("overflow");
        assertArrayEquals(new int[] {0}, body(store.serve(0)));
    }

    @Test
    public void theMainSurfaceIsNeverAffectedByTheCap() {
        for (int i = 0; i < SecureRectangleStore.MAX_LANES; i++) {
            pub("s" + i, 1, 1, 1, 1, 2, 2);
        }
        pub("main", 1, 1, 3, 3, 4, 4); // a NEW lane, cap already reached
        final int[] served = store.serve(0);
        // 16 other lanes + main, each its own rectangle, none of them the overflow rectangle
        assertEquals(SecureRectangleStore.MAX_LANES + 1, served[1]);
        boolean mainPresent = false;
        for (int i = 2; i + 3 < served.length; i += 4) {
            mainPresent |= served[i] == 3 && served[i + 1] == 3 && served[i + 2] == 4 && served[i + 3] == 4;
        }
        assertTrue(mainPresent);
        store.markUnknown("main"); // and the unknown marker bypasses the cap as well
        assertEquals(SecureRectangleStore.MAX_LANES + 1, store.serve(0)[1]);
    }

    @Test
    public void lanesAreCappedButExistingOnesStillUpdate() {
        for (int i = 0; i < SecureRectangleStore.MAX_LANES; i++) {
            pub("s" + i, 1, 1, 1, 1, 2, 2);
        }
        assertEquals(SecureRectangleStore.MAX_LANES, store.laneCount());
        pub("s0", 1, 1, 3, 3, 4, 4);
        assertEquals(SecureRectangleStore.MAX_LANES, store.laneCount());
    }

    // ---- versions -------------------------------------------------------------------------------------

    @Test
    public void versionMovesOnChangeOfRectanglesOriginAndScaleButNotOnNoOps() {
        pub("main", 1, 1, 1, 1, 5, 5);
        final int v1 = store.serve(0)[0];
        assertEquals(1, v1);
        assertEquals("identical re-read", v1, store.serve(0)[0]);
        pub("main", 1, 1, 1, 1, 5, 5);
        assertEquals("no-op write must not move the version", v1, store.serve(0)[0]);
        pub("main", 1, 1, 1, 1, 6, 5);
        final int v2 = store.serve(0)[0];
        assertEquals(v1 + 1, v2);
        env.origin(4, 0);
        final int v3 = store.serve(0)[0];
        assertEquals(v2 + 1, v3);
        pub("main", 2, 1, 1, 1, 6, 5);
        final int v4 = store.serve(0)[0];
        assertEquals(v3 + 1, v4);
        assertEquals(v4, store.serve(0)[0]);
    }

    @Test
    public void versionIsPerDisplay() {
        env.perSurface.put("a", new DisplayEnvironment.SurfaceSample(0, 0, 0, 1000, 2000, 1.0));
        env.perSurface.put("b", new DisplayEnvironment.SurfaceSample(0, 0, 1, 1000, 2000, 1.0));
        pub("a", 1, 1, 1, 1, 5, 5);
        pub("b", 1, 1, 2, 2, 6, 6);
        final int a = store.serve(0)[0];
        final int b = store.serve(1)[0];
        pub("a", 1, 1, 1, 1, 9, 9);
        assertEquals(a + 1, store.serve(0)[0]);
        assertEquals("display 1 is untouched by a change on display 0", b, store.serve(1)[0]);
        assertArrayEquals(new int[] {1, 2, 2, 6, 6}, body(store.serve(1)));
    }

    @Test
    public void versionNeverIsZeroEvenAfterWrapAround() {
        assertEquals(1, SecureRectangleStore.nextVersion(0));
        assertEquals(6, SecureRectangleStore.nextVersion(5));
        assertEquals(1, SecureRectangleStore.nextVersion(Integer.MAX_VALUE));
        assertEquals(1, SecureRectangleStore.nextVersion(-1));
        pub("main", 1, 1, 1, 1, 5, 5);
        assertTrue(store.serve(0)[0] >= 1);
    }

    @Test
    public void servedBuffersAreImmutableSnapshots() {
        final double[] input = {1, 1, 5, 5};
        store.publish(store.page(), "main", 1, 1, input);
        input[2] = 999;
        final int[] first = store.serve(0);
        assertArrayEquals(new int[] {1, 1, 1, 1, 5, 5}, first);
        first[3] = 12345;
        assertArrayEquals(new int[] {1, 1, 1, 1, 5, 5}, store.serve(0));
        assertNotSame(store.serve(0), store.serve(0));
    }

    @Test
    public void everySurfaceHasItsOwnLane() {
        pub("main", 1, 1, 0, 0, 10, 10);
        pub("modal", 1, 1, 0, 0, 10, 10);
        assertEquals(2, store.serve(0)[1]);
        store.release("modal");
        assertArrayEquals(new int[] {1, 0, 0, 10, 10}, body(store.serve(0)));
    }

    @Test
    public void releaseForgetsANonMainSurfaceAndMovesTheVersion() {
        pub("main", 1, 1, 0, 0, 10, 10);
        pub("modal", 1, 1, 0, 0, 20, 20);
        final int before = store.serve(0)[0];
        store.release("modal");
        final int[] after = store.serve(0);
        assertEquals(before + 1, after[0]);
        assertArrayEquals(new int[] {1, 0, 0, 10, 10}, body(after));
        store.release("never-existed");
    }

    @Test
    public void aReleaseFromAnOldPageDoesNotRemoveTheCurrentPagesLaneOfTheSameName() {
        pub("modal", 1, 1, 0, 0, 20, 20);
        final int old = store.page();
        store.startNewPage();                  // the old page's non-main lanes are dropped
        pub("modal", 1, 1, 0, 0, 20, 20);      // the new page publishes the same name
        store.release("modal", (long) old);    // a late release from the old page
        assertEquals(2, store.laneCount()); // main (unknown) and the new modal lane survive
        store.release("modal", (long) store.page());
        assertEquals(1, store.laneCount());
    }

    @Test
    public void releasingMainMakesItUnknownNeverUncovered() {
        pub("main", 1, 1, 0, 0, 10, 10);
        store.release("main");
        // the main surface hosts the app: a late release must not leave it uncovered until the next publish
        assertArrayEquals(new int[] {1, 0, 0, 1000, 2000}, body(store.serve(0)));
    }

    @Test
    public void stateSurvivesAWrapperReplacement() {
        final TestSupport.FakeSdk sdk = new TestSupport.FakeSdk();
        final WrapperRuntime runtime = TestSupport.runtime(env, sdk);
        runtime.secure.publish(1, "main", 1, 1, new double[] {1, 1, 5, 5});
        runtime.registry.register(WrapperIdentity.initial());
        final int[] before = sdk.wrappers.get(0).getSecureRectangles(0);
        runtime.registry.register(new WrapperIdentity("capacitor", "1.0.0", "b", null));
        final int[] after = sdk.wrappers.get(1).getSecureRectangles(0);
        assertArrayEquals("regions and version survive a new wrapper instance", before, after);
    }
}
