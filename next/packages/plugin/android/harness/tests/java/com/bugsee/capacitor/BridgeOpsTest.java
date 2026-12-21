package com.bugsee.capacitor;

import android.content.Context;

import com.bugsee.capacitor.TestSupport.FakeEnv;
import com.bugsee.capacitor.TestSupport.FakeSdk;
import com.bugsee.library.contracts.common.Callback1;

import org.junit.Before;
import org.junit.Test;

import java.io.Serializable;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

public class BridgeOpsTest {
    private static final String CRASH = "com.bugsee.option.capture.crash-signals";

    private static final class FakeLifecycle implements BridgeOps.SdkPort {
        int launches;
        int stops;
        String token;
        Map<String, Serializable> options;
        Boolean result = Boolean.TRUE;
        boolean throwOnLaunch;
        /** When set, launch keeps its completion and calls nothing (an asynchronous completion). */
        boolean deferLaunch;
        Callback1<Boolean> pendingLaunch;
        /** When set, stop keeps its completion and calls nothing. */
        boolean deferStop;
        Runnable pendingStop;

        @Override
        public void launch(final Context context, final String t, final Map<String, Serializable> o, final Callback1<Boolean> done) {
            launches++;
            if (throwOnLaunch) {
                throw new IllegalStateException("secret native text");
            }
            token = t;
            options = o;
            if (deferLaunch) {
                pendingLaunch = done;
                return;
            }
            done.run(result);
        }

        @Override
        public void stop(final Runnable done) {
            stops++;
            if (deferStop) {
                pendingStop = done;
                return;
            }
            done.run();
        }
    }

    /** Manual clock: tasks run only when a test fires them. */
    private static final class ManualScheduler implements BridgeOps.Scheduler {
        final List<Runnable> tasks = new ArrayList<>();
        final List<Long> delays = new ArrayList<>();
        int cancels;

        @Override
        public Runnable schedule(final Runnable task, final long delayMs) {
            tasks.add(task);
            delays.add(delayMs);
            return () -> {
                cancels++;
                tasks.remove(task);
            };
        }

        void fireAll() {
            for (final Runnable task : new ArrayList<>(tasks)) {
                task.run();
            }
        }
    }

    private FakeSdk sdk;
    private WrapperRuntime runtime;
    private FakeLifecycle lifecycle;
    private ManualScheduler scheduler;
    private BridgeOps ops;

    @Before
    public void setUp() {
        sdk = new FakeSdk();
        runtime = TestSupport.runtime(new FakeEnv(), sdk);
        lifecycle = new FakeLifecycle();
        scheduler = new ManualScheduler();
        ops = new BridgeOps(runtime, new ChannelBridge(runtime.registry, () -> null), lifecycle, scheduler);
    }

    private Outcome launch(final Object token, final Object optionsJson) {
        final List<Outcome> out = new ArrayList<>();
        ops.launch(org.mockito.Mockito.mock(Context.class), token, optionsJson, out::add);
        assertEquals("launch answers exactly once", 1, out.size());
        return out.get(0);
    }

    @Test
    public void launchRequiresCrashSignalsAndNeverInventsADefault() {
        final Outcome o = launch("T", "{\"com.bugsee.option.capture.logs\":true}");
        assertEquals(Outcome.Reason.INVALID, o.reason);
        assertEquals("bugsee.launch.invalid", Outcome.code("launch", o.reason));
        assertEquals(0, lifecycle.launches);
        assertEquals(Outcome.Reason.INVALID, launch("T", "{}").reason);
        assertEquals(Outcome.Reason.INVALID, launch("T", "{\"" + CRASH + "\":null}").reason);
        assertEquals(0, lifecycle.launches);
    }

    @Test
    public void launchRejectsMalformedPayloadsAndBadTokens() {
        assertEquals(Outcome.Reason.INVALID, launch("T", "not json").reason);
        assertEquals(Outcome.Reason.INVALID, launch("T", "[1]").reason);
        assertEquals(Outcome.Reason.INVALID, launch("T", "{\"" + CRASH + "\":128} trailing").reason);
        assertEquals(Outcome.Reason.INVALID, launch("T", null).reason);
        assertEquals(Outcome.Reason.INVALID, launch("", "{\"" + CRASH + "\":128}").reason);
        assertEquals(Outcome.Reason.INVALID, launch(null, "{\"" + CRASH + "\":128}").reason);
        assertEquals(Outcome.Reason.INVALID, launch(7, "{\"" + CRASH + "\":128}").reason);
        assertEquals(0, lifecycle.launches);
    }

    @Test
    public void launchForwardsGatedOptionsOnly() {
        final Outcome o = launch("TOKEN", "{\"" + CRASH + "\":3,\"com.bugsee.option.capture.logs\":false,"
                + "\"com.bugsee.option.$$internal-example\":\"x\",\"com.bugsee.option.not.a.key\":1}");
        assertTrue(o.isOk());
        assertEquals("TOKEN", lifecycle.token);
        assertEquals(Integer.valueOf(3), lifecycle.options.get(CRASH));
        assertEquals(Boolean.FALSE, lifecycle.options.get("com.bugsee.option.capture.logs"));
        assertFalse(lifecycle.options.containsKey("com.bugsee.option.$$internal-example"));
        assertFalse(lifecycle.options.containsKey("com.bugsee.option.not.a.key"));
        assertEquals(2, lifecycle.options.size());
    }

    @Test
    public void launchWithoutAContextFailsCodeOnlyAndNeverReachesTheSdk() {
        final List<Outcome> out = new ArrayList<>();
        ops.launch(null, "T", "{\"" + CRASH + "\":128}", out::add); // getContext() is null before the plugin is attached
        assertEquals(1, out.size());
        assertEquals(Outcome.Reason.FAILED, out.get(0).reason);
        assertEquals("bugsee.launch.failed", Outcome.code("launch", out.get(0).reason));
        assertEquals(0, lifecycle.launches);
    }

    @Test
    public void launchFailureIsCodeOnly() {
        lifecycle.result = Boolean.FALSE;
        assertEquals(Outcome.Reason.FAILED, launch("T", "{\"" + CRASH + "\":128}").reason);
        lifecycle.result = Boolean.TRUE;
        lifecycle.throwOnLaunch = true;
        assertEquals(Outcome.Reason.FAILED, launch("T", "{\"" + CRASH + "\":128}").reason);
    }

    @Test
    public void launchResolvesOkOnSubmissionWhenTheSdkCompletesLater() {
        lifecycle.deferLaunch = true;
        final List<Outcome> out = new ArrayList<>();
        ops.launch(org.mockito.Mockito.mock(Context.class), "T", "{\"" + CRASH + "\":128}", out::add);
        assertEquals("answered before the SDK completes (A27)", 1, out.size());
        assertTrue(out.get(0).isOk());
        lifecycle.pendingLaunch.run(Boolean.FALSE); // a later failure cannot reject
        assertEquals(1, out.size());
        assertTrue(out.get(0).isOk());
    }

    @Test
    public void stopResolvesWhenTheSdkCompletes() {
        final List<Outcome> out = new ArrayList<>();
        ops.stop(out::add);
        assertEquals(1, out.size());
        assertTrue(out.get(0).isOk());
        assertEquals(1, lifecycle.stops);
    }

    @Test
    public void stopWithoutACompletionFailsAfterTenSecondsAndALateCompletionIsIgnored() {
        lifecycle.deferStop = true;
        final List<Outcome> out = new ArrayList<>();
        ops.stop(out::add);
        assertTrue("nothing yet", out.isEmpty());
        assertEquals(java.util.Collections.singletonList(10_000L), scheduler.delays);
        scheduler.fireAll();
        assertEquals(1, out.size());
        assertEquals("bugsee.stop.failed", Outcome.code("stop", out.get(0).reason));
        lifecycle.pendingStop.run(); // late completion
        assertEquals("still exactly one answer", 1, out.size());
        assertEquals(Outcome.Reason.FAILED, out.get(0).reason);
    }

    @Test
    public void stopCompletingBeforeTheDeadlineIsOkAndCancelsIt() {
        lifecycle.deferStop = true;
        final List<Outcome> out = new ArrayList<>();
        ops.stop(out::add);
        lifecycle.pendingStop.run();
        assertEquals(1, out.size());
        assertTrue(out.get(0).isOk());
        assertEquals(1, scheduler.cancels);
        scheduler.fireAll();
        assertEquals(1, out.size());
        assertTrue(out.get(0).isOk());
    }

    @Test
    public void aStopThatThrowsFailsAtOnceAndCancelsTheDeadline() {
        final BridgeOps throwing = new BridgeOps(runtime, null, new BridgeOps.SdkPort() {
            @Override
            public void launch(final Context c, final String t, final Map<String, Serializable> o, final Callback1<Boolean> d) {}

            @Override
            public void stop(final Runnable done) {
                throw new IllegalStateException("native text");
            }
        }, scheduler);
        final List<Outcome> out = new ArrayList<>();
        throwing.stop(out::add);
        assertEquals(1, out.size());
        assertEquals(Outcome.Reason.FAILED, out.get(0).reason);
        assertEquals(1, scheduler.cancels);
        assertTrue(scheduler.tasks.isEmpty());
    }

    @Test
    public void setWrapperInfoRejectsMalformedJson() {
        assertEquals(Outcome.Reason.INVALID, ops.setWrapperInfo("{").reason);
        assertEquals(Outcome.Reason.INVALID, ops.setWrapperInfo(null).reason);
        assertEquals(Outcome.Reason.INVALID, ops.setWrapperInfo("[]").reason);
        assertTrue(sdk.wrappers.isEmpty());
        sdk.failWith = new IllegalStateException("native text");
        assertEquals(Outcome.Reason.FAILED, ops.setWrapperInfo("{}").reason);
    }

    @Test
    public void dataReplyValidation() {
        assertEquals(Outcome.Reason.INVALID, ops.dataReply(null, true, "x").reason);
        assertEquals(Outcome.Reason.INVALID, ops.dataReply("", true, "x").reason);
        assertEquals(Outcome.Reason.INVALID, ops.dataReply("d1", "yes", "x").reason);
        assertEquals(Outcome.Reason.INVALID, ops.dataReply("d1", true, null).reason);
        assertTrue(ops.dataReply("unknown-id", true, "x").isOk()); // late or unknown: discarded, not an error
        assertTrue(ops.dataReply("unknown-id", false, null).isOk());
    }

    private static String pubJson(final String surface, final String extra) {
        return "{\"surface\":\"" + surface + "\",\"dpr\":1,\"viewportScale\":1,\"rects\":[[1,1,2,2]]" + extra + "}";
    }

    private static String pubJsonOnPage(final String surface, final int page) {
        return pubJson(surface, ",\"page\":" + page);
    }

    @Test
    public void publishValidation() {
        final String ok = "{\"surface\":\"main\",\"display\":0,\"dpr\":2,\"viewportScale\":1,\"page\":1,\"rects\":[[0,0,10,10]]}";
        assertTrue(ops.publishSecureRectangles(ok).isOk());
        for (final String bad : new String[] {
                "{\"dpr\":2,\"viewportScale\":1,\"page\":1,\"rects\":[]}",
                "{\"surface\":\"\",\"dpr\":2,\"viewportScale\":1,\"page\":1,\"rects\":[]}",
                "{\"surface\":\"main\",\"dpr\":2,\"viewportScale\":1,\"page\":1}",
                "{\"surface\":\"main\",\"dpr\":2,\"viewportScale\":1,\"page\":1,\"rects\":[[0,0,10]]}",
                "{\"surface\":\"main\",\"dpr\":2,\"viewportScale\":1,\"page\":1,\"rects\":[[0,0,10,\"x\"]]}",
                "{\"surface\":\"main\",\"dpr\":2,\"viewportScale\":1,\"page\":1,\"rects\":[[0,0,10,null]]}",
                "{\"surface\":\"main\",\"dpr\":2,\"viewportScale\":1,\"page\":1,\"rects\":[5]}",
                "garbage"}) {
            assertEquals(bad, Outcome.Reason.INVALID, ops.publishSecureRectangles(bad).reason);
        }
        assertEquals(Outcome.Reason.INVALID, ops.releaseSecureSurface("").reason);
        assertEquals(Outcome.Reason.INVALID, ops.releaseSecureSurface(null).reason);
        assertTrue(ops.releaseSecureSurface("main").isOk());
    }

    @Test
    public void thePageTokenIsRequiredAndMustBeAnInteger() {
        assertEquals(Outcome.Reason.INVALID, ops.publishSecureRectangles(pubJson("main", "")).reason);
        for (final String bad : new String[] {",\"page\":\"1\"", ",\"page\":1.5", ",\"page\":null", ",\"page\":true", ",\"page\":[1]"}) {
            assertEquals(bad, Outcome.Reason.INVALID, ops.publishSecureRectangles(pubJson("main", bad)).reason);
        }
        assertEquals("bugsee.publishSecureRectangles.invalid",
                Outcome.code("publishSecureRectangles", ops.publishSecureRectangles(pubJson("main", "")).reason));
    }

    @Test
    public void aClaimFieldIsAnUnknownFieldAndInvalid() {
        assertEquals(Outcome.Reason.INVALID, ops.publishSecureRectangles(pubJson("main", ",\"page\":1,\"claim\":1")).reason);
        assertEquals(Outcome.Reason.INVALID, ops.publishSecureRectangles(pubJson("main", ",\"page\":1,\"surprise\":1")).reason);
    }

    @Test
    public void onlyTheCurrentPageIsAcceptedOthersAreStaleAndFailTheMainSurfaceClosed() {
        assertTrue(ops.publishSecureRectangles(pubJsonOnPage("main", 1)).isOk());
        assertEquals(java.util.Arrays.asList(1, 1, 1, 2, 2), toList(runtime.secure.serve(0), 1));
        final Outcome stale = ops.publishSecureRectangles(pubJsonOnPage("main", 7));
        assertEquals(Outcome.Reason.STALE, stale.reason);
        assertEquals("bugsee.publishSecureRectangles.stale", Outcome.code("publishSecureRectangles", stale.reason));
        assertEquals("a stale publish leaves the main surface UNKNOWN (fail closed)",
                java.util.Arrays.asList(1, 0, 0, 1000, 2000), toList(runtime.secure.serve(0), 1));
        assertEquals(Outcome.Reason.STALE, ops.publishSecureRectangles(pubJsonOnPage("main", 0)).reason);
        assertTrue(ops.publishSecureRectangles(pubJsonOnPage("main", 1)).isOk());
        assertEquals(java.util.Arrays.asList(1, 1, 1, 2, 2), toList(runtime.secure.serve(0), 1));
    }

    private List<Integer> servedBody() {
        return toList(runtime.secure.serve(0), 1);
    }

    @Test
    public void anOverCapPublishFailsMainClosedInsteadOfLeavingTheOldRectsInForce() {
        assertTrue(ops.publishSecureRectangles(pubJsonOnPage("main", 1)).isOk());
        assertEquals(java.util.Arrays.asList(1, 1, 1, 2, 2), servedBody());
        final StringBuilder rects = new StringBuilder();
        for (int i = 0; i <= SecureRectangleStore.MAX_RECTS_PER_PUBLISH; i++) {
            rects.append(i == 0 ? "" : ",").append("[1,1,2,2]");
        }
        final Outcome over = ops.publishSecureRectangles("{\"surface\":\"main\",\"page\":1,\"dpr\":1,\"viewportScale\":1,\"rects\":[" + rects + "]}");
        assertEquals("still rejected with the code only", Outcome.Reason.INVALID, over.reason);
        assertEquals("one display-bounds rectangle, not the old rects", java.util.Arrays.asList(1, 0, 0, 1000, 2000), servedBody());
        assertTrue("a later valid publish on the current page recovers", ops.publishSecureRectangles(pubJsonOnPage("main", 1)).isOk());
        assertEquals(java.util.Arrays.asList(1, 1, 1, 2, 2), servedBody());
    }

    @Test
    public void everyAttributableInvalidPublishFailsMainClosed() {
        for (final String bad : new String[] {
                "{\"surface\":\"main\",\"page\":1,\"dpr\":1,\"viewportScale\":1}", // no rects
                "{\"surface\":\"main\",\"page\":1,\"dpr\":1,\"viewportScale\":1,\"rects\":[[1,1,2]]}",
                "{\"surface\":\"main\",\"page\":1,\"dpr\":1,\"viewportScale\":1,\"rects\":[[1,1,2,\"x\"]]}",
                "{\"surface\":\"main\",\"page\":1,\"dpr\":1,\"viewportScale\":1,\"rects\":[],\"claim\":1}"}) {
            assertTrue(ops.publishSecureRectangles(pubJsonOnPage("main", 1)).isOk());
            assertEquals(Outcome.Reason.INVALID, ops.publishSecureRectangles(bad).reason);
            assertEquals(bad, java.util.Arrays.asList(1, 0, 0, 1000, 2000), toList(runtime.secure.serve(0), 1));
            assertTrue(ops.publishSecureRectangles(pubJsonOnPage("main", 1)).isOk());
        }
    }

    @Test
    public void anInvalidPublishForANonMainSurfaceMarksItsLaneUnknownButCreatesNothing() {
        assertEquals(Outcome.Reason.INVALID, ops.publishSecureRectangles("{\"surface\":\"junk\",\"page\":1,\"rects\":5}").reason);
        assertEquals("no lane is created for a surface that never had one", 0, runtime.secure.laneCount());
        assertTrue(ops.publishSecureRectangles(pubJsonOnPage("modal", 1)).isOk());
        assertEquals(Outcome.Reason.INVALID, ops.publishSecureRectangles("{\"surface\":\"modal\",\"page\":1,\"rects\":5}").reason);
        assertEquals("the old modal rectangles are no longer in force", java.util.Arrays.asList(1, 0, 0, 1000, 2000), servedBody());
        assertEquals(1, runtime.secure.laneCount());
    }

    @Test
    public void aMalformedPayloadThatCannotBeAttributedToASurfaceMarksNothing() {
        // No readable surface: nothing to mark. Documented in BridgeOps; the JS side republishes.
        assertTrue(ops.publishSecureRectangles(pubJsonOnPage("main", 1)).isOk());
        for (final String bad : new String[] {"garbage", "[1]", "{\"page\":1,\"rects\":[]}"}) {
            assertEquals(Outcome.Reason.INVALID, ops.publishSecureRectangles(bad).reason);
        }
        assertEquals(java.util.Arrays.asList(1, 1, 1, 2, 2), servedBody());
    }

    @Test
    public void anInvalidMainPublishFailsMainClosedEvenWhenItsPageIsMissingOrNotAnInteger() {
        for (final String bad : new String[] {"{\"surface\":\"main\",\"rects\":[]}",
                "{\"surface\":\"main\",\"page\":\"x\",\"rects\":[]}",
                "{\"surface\":\"main\",\"page\":1.5,\"rects\":[]}"}) {
            assertTrue(ops.publishSecureRectangles(pubJsonOnPage("main", 1)).isOk());
            final Outcome outcome = ops.publishSecureRectangles(bad);
            assertEquals(bad, Outcome.Reason.INVALID, outcome.reason);
            assertFalse("no page, so no old-page pageChanged request: " + bad, outcome.staleMain);
            assertEquals(bad, java.util.Arrays.asList(1, 0, 0, 1000, 2000), servedBody());
        }
    }

    @Test
    public void anInvalidNonMainPublishWithoutAReadablePageStillCreatesAndMarksNothing() {
        assertTrue(ops.publishSecureRectangles(pubJsonOnPage("modal", 1)).isOk());
        final List<Integer> before = servedBody();
        assertEquals(Outcome.Reason.INVALID, ops.publishSecureRectangles("{\"surface\":\"modal\",\"rects\":[]}").reason);
        assertEquals(Outcome.Reason.INVALID, ops.publishSecureRectangles("{\"surface\":\"junk\",\"page\":\"x\",\"rects\":[]}").reason);
        assertEquals(1, runtime.secure.laneCount());
        assertEquals("nothing was marked", before, servedBody());
    }

    @Test
    public void aStalePublishForAnotherSurfaceChangesNothing() {
        assertEquals(Outcome.Reason.STALE, ops.publishSecureRectangles(pubJsonOnPage("modal", 9)).reason);
        assertEquals(0, runtime.secure.laneCount());
    }

    @Test
    public void aPublishWithoutDprOrScaleIsAcceptedButTheSurfaceFailsClosed() {
        assertTrue(ops.publishSecureRectangles("{\"surface\":\"main\",\"page\":1,\"rects\":[[0,0,10,10]]}").isOk());
        assertEquals(java.util.Arrays.asList(1, 0, 0, 1000, 2000), toList(runtime.secure.serve(0), 1));
        assertTrue(ops.publishSecureRectangles("{\"surface\":\"main\",\"page\":1,\"dpr\":0,\"viewportScale\":1,\"rects\":[[0,0,10,10]]}").isOk());
        assertEquals(java.util.Arrays.asList(1, 0, 0, 1000, 2000), toList(runtime.secure.serve(0), 1));
        assertTrue(ops.publishSecureRectangles("{\"surface\":\"main\",\"page\":1,\"dpr\":2,\"viewportScale\":2,\"rects\":[[0,0,10,10]]}").isOk());
        assertEquals(java.util.Arrays.asList(1, 0, 0, 1000, 2000), toList(runtime.secure.serve(0), 1));
    }

    @Test
    public void thePublishUsesTheDprJsSentAndIgnoresItsDisplay() {
        assertTrue(ops.publishSecureRectangles("{\"surface\":\"main\",\"display\":7,\"page\":1,\"dpr\":3,\"viewportScale\":1,\"rects\":[[1,1,2,2]]}").isOk());
        ((TestSupport.FakeEnv) runtime.environment).density(3.0);
        assertEquals(java.util.Arrays.asList(1, 3, 3, 6, 6), toList(runtime.secure.serve(0), 1));
    }

    @Test
    public void overflowIsAcceptedAndServedFailClosed() {
        for (int i = 0; i < SecureRectangleStore.MAX_LANES; i++) {
            assertTrue(ops.publishSecureRectangles(
                    "{\"surface\":\"s" + i + "\",\"page\":1,\"dpr\":1,\"viewportScale\":1,\"rects\":[]}").isOk());
        }
        assertEquals("the regular lanes are full but empty: nothing is served", java.util.Collections.singletonList(0), servedBody());
        assertTrue(ops.publishSecureRectangles(pubJsonOnPage("one-too-many", 1)).isOk());
        final int extent = SecureRectangleStore.FALLBACK_EXTENT;
        assertEquals("the surface beyond the cap is served as one fail-closed rectangle",
                java.util.Arrays.asList(1, 0, 0, extent, extent), servedBody());
    }

    private static List<Integer> toList(final int[] buffer, final int from) {
        final List<Integer> out = new ArrayList<>();
        for (int i = from; i < buffer.length; i++) {
            out.add(buffer[i]);
        }
        return out;
    }

    @Test
    public void aMalformedReleasePageIsInvalidAndAnAbsentOneKeepsThePlainBehaviour() {
        ops.publishSecureRectangles("{\"surface\":\"modal\",\"page\":1,\"dpr\":1,\"viewportScale\":1,\"rects\":[[0,0,10,10]]}");
        assertEquals(Outcome.Reason.INVALID, ops.releaseSecureSurface("modal", "x").reason);
        assertEquals(Outcome.Reason.INVALID, ops.releaseSecureSurface("modal", 1.5).reason);
        assertTrue(ops.releaseSecureSurface("modal", null).isOk());
    }

    @Test
    public void aPublishThenReleaseGoesThroughTheStore() {
        ops.publishSecureRectangles("{\"surface\":\"main\",\"page\":1,\"dpr\":1,\"viewportScale\":1,\"rects\":[[0,0,10,10]]}");
        assertEquals(1, runtime.secure.serve(0)[1]);
        ops.releaseSecureSurface("main");
        final int[] served = runtime.secure.serve(0);
        assertEquals(1, served[1]); // main is unknown (one display-bounds rectangle), never uncovered
        assertEquals(0, served[2]);
        assertEquals(0, served[3]);
    }

    @Test
    public void wrapperReadyReleasesTheHoldOnTheLatestChannelOnlyAndIsIdempotent() {
        runtime.registry.register(WrapperIdentity.initial());
        runtime.registry.register(new WrapperIdentity("capacitor", "1", "1", null));
        assertTrue(ops.wrapperReady().isOk());
        assertTrue(ops.wrapperReady().isOk());
        verify(sdk.channels.get(0), never()).onWrapperReady();
        verify(sdk.channels.get(1), org.mockito.Mockito.times(2)).onWrapperReady();
    }

    @Test
    public void wrapperReadyBeforeAnyChannelIsRememberedAndReleasesTheHoldOnceWhenTheChannelArrives() {
        assertTrue("not an error: the request is remembered", ops.wrapperReady().isOk());
        assertTrue(ops.wrapperReady().isOk());
        runtime.registry.register(WrapperIdentity.initial());
        verify(sdk.channels.get(0), org.mockito.Mockito.times(1)).onWrapperReady();
    }

    @Test
    public void aRememberedReadyAlsoReleasesAReplacementChannelExactlyOnce() {
        runtime.registry.register(WrapperIdentity.initial());
        assertTrue(ops.wrapperReady().isOk());
        verify(sdk.channels.get(0), org.mockito.Mockito.times(1)).onWrapperReady();
        runtime.registry.register(new WrapperIdentity("capacitor", "1", "1", null)); // new wrapper, new channel
        verify(sdk.channels.get(0), org.mockito.Mockito.times(1)).onWrapperReady();
        verify(sdk.channels.get(1), org.mockito.Mockito.times(1)).onWrapperReady();
    }

    @Test
    public void nativeNeverReleasesTheHoldOnItsOwn() {
        runtime.registry.register(WrapperIdentity.initial());
        runtime.secure.publish(1, "main", 1, 1, new double[] {0, 0, 1, 1});
        runtime.secure.serve(0);
        verify(sdk.channels.get(0), never()).onWrapperReady();
        assertNull(null);
        assertSame(sdk.channels.get(0), runtime.registry.channel());
    }
}
