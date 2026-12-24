package com.bugsee.capacitor;

import android.content.Context;

import com.bugsee.capacitor.TestSupport.FakeEnv;
import com.bugsee.capacitor.TestSupport.FakeSdk;
import com.bugsee.library.contracts.common.Callback1;
import com.bugsee.library.contracts.internal.BugseeWrapperChannel;

import org.junit.Before;
import org.junit.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

/**
 * Issue 69: the startup hold has no time limit, and it is given up when the JS layer that was to release it is gone (renderer loss, a new
 * page, the plugin destroyed) or says it failed, after the SDK was launched. Each trigger, and that a merely slow JS keeps the hold.
 */
public class StartupHoldReleaseTest {
    private static final String LAUNCH_OPTIONS = "{\"com.bugsee.option.capture.crash-signals\":128}";

    private FakeSdk sdk;
    private WrapperRuntime runtime;
    private BridgeOps ops;
    private BridgeGlue glue;
    private final List<Outcome> answers = new ArrayList<>();
    private Callback1<Boolean> pendingLaunch;
    private Runnable pendingStop;
    /** The stop deadlines (10 s in production) the test fires by hand. */
    private final List<Runnable> deadlines = new ArrayList<>();
    /** The page numbers announced to JS with pageChanged. */
    private final List<Integer> pageChanged = new ArrayList<>();
    private boolean deferLaunch;
    /** Runs inside sdk.launch, before it answers. */
    private Runnable duringLaunch;
    private boolean deferStop;
    private boolean launchResult = true;
    /** What the SDK would pull at the moment onWrapperReady ran: [version, count, l, t, r, b]. */
    private int[] servedAtRelease;

    @Before
    public void setUp() {
        sdk = new FakeSdk();
        runtime = TestSupport.runtime(new FakeEnv(), sdk);
        final BridgeOps.SdkPort port = mock(BridgeOps.SdkPort.class);
        doAnswer(inv -> {
            final Callback1<Boolean> done = inv.getArgument(3);
            if (duringLaunch != null) {
                duringLaunch.run();
            }
            if (deferLaunch) {
                pendingLaunch = done;
            } else {
                done.run(launchResult);
            }
            return null;
        }).when(port).launch(any(Context.class), anyString(), any(), any());
        doAnswer(inv -> {
            final Runnable done = inv.getArgument(0);
            if (deferStop) {
                pendingStop = done;
            } else {
                done.run();
            }
            return null;
        }).when(port).stop(any());
        ops = new BridgeOps(runtime, new ChannelBridge(runtime.registry, () -> null), port, (task, delayMs) -> {
            deadlines.add(task);
            return () -> deadlines.remove(task);
        });
        ops.endpointSource = c -> null; // the mock Context cannot be read, which refuses a launch (fail closed, A44)
        glue = new BridgeGlue(runtime, ops, new BridgeGlue.Host() {
            @Override
            public void notifyListeners(final String event, final Map<String, Object> payload) {
                if (BridgeGlue.EVENT_PAGE_CHANGED.equals(event)) {
                    pageChanged.add(((Number) payload.get("page")).intValue());
                }
            }

            @Override
            public boolean hasListeners(final String event) {
                return BridgeGlue.EVENT_PAGE_CHANGED.equals(event);
            }
        });
        runtime.registry.register(WrapperIdentity.initial());
        doAnswer(inv -> {
            servedAtRelease = runtime.secure.serve(0);
            return null;
        }).when(channel()).onWrapperReady();
    }

    /** A plugin call that carries {@code failed}; returns how many times it resolved. */
    private int ready(final Object failed) {
        final int[] resolved = new int[1];
        glue.wrapperReady(new BridgeGlue.Call() {
            @Override
            public Object opt(final String key) {
                return "failed".equals(key) ? failed : null;
            }

            @Override
            public void resolve() {
                resolved[0]++;
            }

            @Override
            public void resolveWith(final Map<String, Object> result) {
                resolved[0]++;
            }

            @Override
            public void rejectCode(final String code) {
                throw new AssertionError("wrapperReady must not reject: " + code);
            }
        });
        return resolved[0];
    }

    private BugseeWrapperChannel channel() {
        return sdk.channels.get(0);
    }

    private void launchOk() {
        ops.launch(mock(Context.class), "T", LAUNCH_OPTIONS, answers::add);
        assertTrue(answers.get(answers.size() - 1).isOk());
    }

    /** A valid main set (one 5x5 rectangle at 1,1) on page 1, as a page that finished publishing. */
    private void publishMain() {
        runtime.secure.publish(1, "main", 1, 1, new double[] {1, 1, 5, 5});
    }

    /** main is served as the display-bounds rectangle (the FakeEnv display is 1000x2000), whatever was published. */
    private void assertMainMasked(final int[] served) {
        assertEquals(1, served[1]);
        assertArrayEquals(new int[] {0, 0, 1000, 2000}, new int[] {served[2], served[3], served[4], served[5]});
    }

    // ---- JS that is merely slow keeps the hold -----------------------------------------------------

    @Test
    public void aSlowJsKeepsTheHoldForeverNativeHasNoTimer() {
        launchOk();
        publishMain();
        for (int i = 0; i < 50; i++) {
            runtime.secure.serve(0); // the SDK pulls on every frame
        }
        verify(channel(), never()).onWrapperReady();
        assertTrue("no timer of any kind is scheduled by a launch", deadlines.isEmpty());
    }

    @Test
    public void nothingIsReleasedBeforeTheSdkWasLaunchedSoALateJsLaunchIsStillHeld() {
        // JS has not launched (slow boot, or it never will): a renderer loss, a new page or the plugin's destruction must not release, because
        // the SDK's release is sticky for the process and a later launch would then start unheld.
        glue.onRendererGone();
        glue.onDestroy();
        assertEquals(0, runtime.abandonStartupHold(true));
        verify(channel(), never()).onWrapperReady();
        launchOk();
        assertTrue("the launch after all of that is still watched", runtime.registry.takeHoldWatch());
    }

    @Test
    public void aRefusedLaunchDoesNotStartTheWatch() {
        launchResult = false;
        ops.launch(mock(Context.class), "T", LAUNCH_OPTIONS, answers::add);
        assertFalse(answers.get(0).isOk());
        glue.onRendererGone();
        verify(channel(), never()).onWrapperReady();
    }

    // ---- the triggers ----------------------------------------------------------------------------------

    @Test
    public void rendererLossAfterTheLaunchReleasesTheHoldWithMainMasked() {
        launchOk();
        publishMain();
        glue.onRendererGone();
        verify(channel(), times(1)).onWrapperReady();
        assertMainMasked(servedAtRelease);
    }

    @Test
    public void aNewPageInFallbackModeReleasesTheHoldWithMainMasked() {
        launchOk();
        publishMain();
        glue.setCommitHook(false);
        glue.onPageStarted();
        verify(channel(), times(1)).onWrapperReady();
        assertMainMasked(servedAtRelease);
    }

    @Test
    public void inCommitModeTheCommitNotTheStartReleases() {
        launchOk();
        publishMain();
        glue.setCommitHook(true);
        glue.commitClientStarting(true);
        glue.onPageStarted(); // the old document is still shown and its JS may still say ready
        glue.commitClientStarting(false);
        verify(channel(), never()).onWrapperReady();
        glue.onDocumentCommitted();
        verify(channel(), times(1)).onWrapperReady();
        assertMainMasked(servedAtRelease);
    }

    @Test
    public void destroyingThePluginReleasesTheHoldWithMainMasked() {
        launchOk();
        publishMain();
        glue.onDestroy();
        verify(channel(), times(1)).onWrapperReady();
        assertMainMasked(servedAtRelease);
    }

    @Test
    public void aJsLaunchThatFailedAndCouldNotStopTheSdkReleasesTheHoldWithMainMasked() {
        launchOk();
        publishMain();
        assertEquals(1, ready(Boolean.TRUE));
        verify(channel(), times(1)).onWrapperReady();
        assertMainMasked(servedAtRelease);
    }

    @Test
    public void everyTriggerReleasesOnceAndAnyLaterOneChangesNothing() {
        launchOk();
        glue.onRendererGone();
        glue.onRendererGone();
        glue.onDestroy();
        assertEquals(1, ready(Boolean.TRUE));
        verify(channel(), times(1)).onWrapperReady();
    }

    // ---- no trigger after a normal release, a stop or a failed stop ----------------------------------------

    @Test
    public void aFailedFlagAfterANormalReleaseLeavesAHealthySessionUnmasked() {
        launchOk();
        publishMain();
        assertTrue(ops.wrapperReady().isOk());
        final int[] before = runtime.secure.serve(0);
        assertEquals(1, ready(Boolean.TRUE));
        glue.onDestroy();
        assertArrayEquals(before, runtime.secure.serve(0));
        verify(channel(), times(1)).onWrapperReady(); // the destroy and the flag added no release
    }

    @Test
    public void aFailedFlagWithoutALaunchedSdkDoesNothing() {
        publishMain();
        final int[] before = runtime.secure.serve(0);
        assertEquals(1, ready(Boolean.TRUE));
        verify(channel(), never()).onWrapperReady();
        assertArrayEquals(before, runtime.secure.serve(0));
    }

    @Test
    public void onlyTheBooleanTrueGivesTheHoldUpAnythingElseIsAPlainReady() {
        launchOk();
        publishMain();
        final int[] before = runtime.secure.serve(0);
        assertEquals(1, ready("true"));
        verify(channel(), times(1)).onWrapperReady();
        assertArrayEquals("a plain ready does not mask", before, servedAtRelease);
    }

    @Test
    public void aStoppedSdkHasNothingToGiveUpAndTheNextLaunchIsHeldAgain() {
        launchOk();
        final List<Outcome> out = new ArrayList<>();
        ops.stop(out::add);
        assertTrue(out.get(0).isOk());
        sdk.wrappers.get(0).onLifecycleEvent("com.bugsee.lifecycle.Stopped", null); // the last status stays "stopped" until the next launch reports
        glue.onRendererGone();
        verify(channel(), never()).onWrapperReady();
        launchOk();
        glue.onRendererGone();
        verify(channel(), times(1)).onWrapperReady();
    }

    @Test
    public void aStopThatCompletesAfterItsDeadlineStillEndsTheWatchWhenNoNewLaunchCameInBetween() {
        launchOk();
        deferStop = true;
        ops.stop(answers::add);
        assertEquals(1, deadlines.size());
        deadlines.get(0).run(); // the 10 s deadline: the stop answers failed
        assertFalse(answers.get(answers.size() - 1).isOk());
        pendingStop.run(); // the SDK finishes stopping after all: the run is over
        glue.onRendererGone();
        verify(channel(), never()).onWrapperReady();
    }

    @Test
    public void aStopThatCompletesAfterItsDeadlineDoesNotEndTheWatchOfALaunchMadeSince() {
        launchOk();
        deferStop = true;
        ops.stop(answers::add);
        deadlines.get(0).run(); // failed at the deadline; the app launches again
        deferStop = false;
        launchOk(); // a newer launch armed its own watch
        pendingStop.run(); // the first stop completes late
        glue.onRendererGone();
        verify(channel(), times(1)).onWrapperReady();
    }

    @Test
    public void aStopFailedAtItsDeadlineLeavesTheHoldWatchedUntilItCompletes() {
        launchOk();
        deferStop = true;
        ops.stop(answers::add);
        deadlines.get(0).run();
        glue.onRendererGone(); // the SDK may still be running held
        verify(channel(), times(1)).onWrapperReady();
    }

    @Test
    public void aStopThatFailedLeavesTheSdkRunningSoTheHoldIsStillWatched() {
        launchOk();
        final BridgeOps.SdkPort failing = mock(BridgeOps.SdkPort.class);
        doAnswer(inv -> {
            throw new IllegalStateException("secret native text");
        }).when(failing).stop(any());
        final BridgeOps failingOps = new BridgeOps(runtime, new ChannelBridge(runtime.registry, () -> null), failing);
        final List<Outcome> out = new ArrayList<>();
        failingOps.stop(out::add);
        assertFalse(out.get(0).isOk());
        glue.onRendererGone();
        verify(channel(), times(1)).onWrapperReady();
    }

    @Test
    public void aLaunchAfterANormalReleaseIsNotWatchedTheSdkNeverHoldsAgain() {
        launchOk();
        assertTrue(ops.wrapperReady().isOk());
        final List<Outcome> out = new ArrayList<>();
        ops.stop(out::add);
        launchOk();
        glue.onRendererGone();
        verify(channel(), times(1)).onWrapperReady(); // the normal release only
    }

    @Test
    public void aLaunchThatCompletesLaterIsWatchedFromItsSubmission() {
        deferLaunch = true;
        launchOk();
        glue.onRendererGone();
        verify(channel(), times(1)).onWrapperReady();
    }

    @Test
    public void aLaunchTheSdkRefusesLaterEndsTheWatchSoNothingIsReleasedForAnSdkThatNeverLaunched() {
        deferLaunch = true;
        launchOk(); // submitted: answered ok, watched
        pendingLaunch.run(Boolean.FALSE); // refused after the call returned: ignored for the answer (A27), but nothing records
        glue.onRendererGone();
        verify(channel(), never()).onWrapperReady();
    }

    @Test
    public void aLaunchTheSdkRefusesSynchronouslyLeavesAnEarlierLaunchesWatchAlone() {
        launchOk(); // watched
        launchResult = false;
        ops.launch(mock(Context.class), "T", LAUNCH_OPTIONS, answers::add); // e.g. refused because the SDK already runs
        assertFalse(answers.get(answers.size() - 1).isOk());
        glue.onRendererGone();
        verify(channel(), times(1)).onWrapperReady();
    }

    @Test
    public void aTriggerInsideTheSdkLaunchCallIsNotLost() {
        // The SDK is held from its first frame, so the watch starts before sdk.launch runs: the plugin's destruction (UI thread) can land
        // while the plugin thread is still inside it.
        duringLaunch = glue::onDestroy;
        launchOk();
        verify(channel(), times(1)).onWrapperReady();
    }

    @Test
    public void aThrowingLaunchStartsNoWatch() {
        final BridgeOps.SdkPort throwing = mock(BridgeOps.SdkPort.class);
        doAnswer(inv -> {
            throw new IllegalStateException("secret native text");
        }).when(throwing).launch(any(Context.class), anyString(), any(), any());
        final BridgeOps throwingOps = new BridgeOps(runtime, new ChannelBridge(runtime.registry, () -> null), throwing);
        throwingOps.endpointSource = c -> null;
        throwingOps.launch(mock(Context.class), "T", LAUNCH_OPTIONS, answers::add);
        assertFalse(answers.get(0).isOk());
        glue.onRendererGone();
        verify(channel(), never()).onWrapperReady();
    }

    @Test
    public void aDocumentThatLaunchesAfterTheFallbackPageStartIsGivenUpOnWhenTheNewPageHasLoaded() {
        glue.setCommitHook(false);
        glue.onPageStarted(); // navigation starts: nothing is watched yet, so nothing to give up
        verify(channel(), never()).onWrapperReady();
        launchOk(); // the old document's JS, still alive until the new one loads, launches meanwhile (a launch has no page token)
        verify(channel(), never()).onWrapperReady();
        glue.onPageLoaded(); // the new page finished loading: the document that launched is gone or racing its own load
        verify(channel(), times(1)).onWrapperReady();
        assertMainMasked(servedAtRelease);
    }

    @Test
    public void inCommitModeTheLoadedHookGivesNothingUp() {
        glue.setCommitHook(true);
        launchOk();
        glue.onPageLoaded();
        verify(channel(), never()).onWrapperReady();
    }

    @Test
    public void aRefusedLaunchDoesNotStopAnEarlierStopFromEndingTheWatch() {
        launchOk();
        deferStop = true;
        ops.stop(answers::add);
        deadlines.get(0).run(); // failed at the deadline
        deferStop = false;
        launchResult = false;
        ops.launch(mock(Context.class), "T", LAUNCH_OPTIONS, answers::add); // refused, the SDK still stops
        pendingStop.run();
        glue.onRendererGone();
        verify(channel(), never()).onWrapperReady();
    }

    @Test
    public void aGiveUpThatIsNotItselfANewPageBumpsAndAnnouncesIt() {
        launchOk();
        publishMain();
        final int before = runtime.secure.page();
        assertEquals(1, ready(Boolean.TRUE));
        assertEquals(before + 1, runtime.secure.page());
        assertEquals(java.util.Collections.singletonList(before + 1), pageChanged);
        // The page that is still alive republishes under the announced number and unmasks itself: it never stays masked for the session.
        runtime.secure.publish(runtime.secure.page(), "main", 1, 1, new double[] {1, 1, 5, 5});
        final int[] served = runtime.secure.serve(0);
        assertArrayEquals(new int[] {1, 1, 5, 5}, new int[] {served[2], served[3], served[4], served[5]});
    }

    @Test
    public void aGiveUpThatIsAlreadyANewPageAnnouncesItOnceNotTwice() {
        launchOk();
        final int before = runtime.secure.page();
        glue.onRendererGone();
        assertEquals(before + 1, runtime.secure.page());
        assertEquals(java.util.Collections.singletonList(before + 1), pageChanged);
    }

    @Test
    public void thePluginDestroyAnnouncesTheNewPage() {
        launchOk();
        glue.onDestroy();
        assertEquals(1, pageChanged.size());
    }

    @Test
    public void theFallbackPageFinishedAnnouncesTheNewPage() {
        glue.setCommitHook(false);
        glue.onPageStarted();
        launchOk();
        pageChanged.clear();
        glue.onPageLoaded();
        assertEquals(1, pageChanged.size());
    }

    @Test
    public void aLateRefusalOfAnEarlierLaunchDoesNotLetALateStopEndALaterLaunchsWatch() {
        deferLaunch = true;
        launchOk(); // B, submitted
        final Callback1<Boolean> refuseB = pendingLaunch;
        deferStop = true;
        ops.stop(answers::add); // S begins while B is the newest live launch
        refuseB.run(Boolean.FALSE); // B is refused after the call returned
        deferLaunch = false;
        launchOk(); // C
        pendingStop.run(); // S completes late
        glue.onRendererGone();
        verify(channel(), times(1)).onWrapperReady(); // C was still watched
    }

    @Test
    public void aLateRefusalDoesNotBringBackAWatchAStopAlreadyEnded() {
        launchOk(); // A
        deferLaunch = true;
        launchOk(); // B, submitted
        final Callback1<Boolean> refuseB = pendingLaunch;
        deferStop = true;
        ops.stop(answers::add);
        pendingStop.run(); // the stop completes: A's run is over, the watch ended
        refuseB.run(Boolean.FALSE); // B is refused late: it must not restore A's watch
        glue.onRendererGone();
        verify(channel(), never()).onWrapperReady();
    }

    @Test
    public void aLateRefusalDoesNotBringBackAWatchJsAlreadyReleased() {
        launchOk(); // A, watched
        deferLaunch = true;
        launchOk(); // B submitted while A is watched
        final Callback1<Boolean> refuseB = pendingLaunch;
        assertEquals(1, ready(null)); // JS says ready: the hold is released for good
        refuseB.run(Boolean.FALSE);
        final int page = runtime.secure.page();
        glue.onDestroy();
        assertEquals("a healthy released session is neither masked nor announced", page, runtime.secure.page());
        assertTrue(pageChanged.isEmpty());
    }

    @Test
    public void aStopThatCompletesWhileANewerLaunchIsPendingAndThatLaunchIsRefusedLeavesNoWatch() {
        launchOk(); // A
        deferStop = true;
        ops.stop(answers::add);
        deadlines.get(0).run(); // failed at the deadline
        deferLaunch = true;
        launchOk(); // B submitted
        final Callback1<Boolean> refuseB = pendingLaunch;
        pendingStop.run(); // the first stop completes while B is pending
        refuseB.run(Boolean.FALSE); // B refused: nothing runs
        glue.onRendererGone();
        verify(channel(), never()).onWrapperReady();
    }

    @Test
    public void aThrowAfterTheSdkConfirmedTheLaunchKeepsTheWatch() {
        final BridgeOps.SdkPort port = mock(BridgeOps.SdkPort.class);
        doAnswer(inv -> {
            ((Callback1<Boolean>) inv.getArgument(3)).run(true);
            throw new IllegalStateException("secret native text");
        }).when(port).launch(any(Context.class), anyString(), any(), any());
        final BridgeOps confirmedOps = new BridgeOps(runtime, new ChannelBridge(runtime.registry, () -> null), port);
        confirmedOps.endpointSource = c -> null;
        confirmedOps.launch(mock(Context.class), "T", LAUNCH_OPTIONS, answers::add);
        assertTrue(answers.get(0).isOk());
        glue.onRendererGone();
        verify(channel(), times(1)).onWrapperReady();
    }

    @Test
    public void twoOverlappingLaunchesRefusedInLaunchOrderLeaveNoWatch() {
        deferLaunch = true;
        launchOk(); // A
        final Callback1<Boolean> refuseA = pendingLaunch;
        launchOk(); // B
        final Callback1<Boolean> refuseB = pendingLaunch;
        refuseA.run(Boolean.FALSE);
        refuseB.run(Boolean.FALSE);
        glue.onRendererGone();
        verify(channel(), never()).onWrapperReady();
    }

    @Test
    public void refusingTheNewerOfTwoOverlappingLaunchesKeepsTheWatchForTheOlder() {
        deferLaunch = true;
        launchOk(); // A
        final Callback1<Boolean> refuseA = pendingLaunch;
        launchOk(); // B
        final Callback1<Boolean> refuseB = pendingLaunch;
        refuseB.run(Boolean.FALSE);
        glue.onRendererGone(); // A is still live
        verify(channel(), times(1)).onWrapperReady();
        refuseA.run(Boolean.FALSE); // refused too, after the give-up: nothing more happens
        verify(channel(), times(1)).onWrapperReady();
    }

    @Test
    public void aGiveUpDuringACommitModeNavigationKeepsTheOldDocumentsRectanglesMasked() {
        glue.setCommitHook(true);
        launchOk();
        publishMain(); // the old document: one 5x5 rectangle at 1,1
        glue.commitClientStarting(true);
        glue.onPageStarted(); // the navigation starts; the old document is still painted
        glue.commitClientStarting(false);
        assertEquals(1, ready(Boolean.TRUE)); // its JS gives the hold up
        // the new document's script publishes (under the announced page) before its commit
        runtime.secure.publish(runtime.secure.page(), "main", 1, 1, new double[] {50, 50, 60, 60});
        final int[] served = runtime.secure.serve(0);
        assertEquals("the new document's rectangle AND the old document's copy", 2, served[1]);
        final java.util.Set<String> rects = new java.util.HashSet<>();
        for (int i = 0; i < served[1]; i++) {
            rects.add(served[2 + 4 * i] + "," + served[3 + 4 * i] + "," + served[4 + 4 * i] + "," + served[5 + 4 * i]);
        }
        assertTrue(rects.contains("1,1,5,5"));
        assertTrue(rects.contains("50,50,60,60"));
    }

    // ---- ordering and a channel that has not arrived ---------------------------------------------------------

    @Test
    public void mainIsMaskedBeforeTheSdkIsToldAndStaysMaskedUntilAPageValidlyPublishes() {
        launchOk();
        publishMain();
        assertTrue(runtime.abandonStartupHold(false) > 0);
        assertMainMasked(servedAtRelease); // read INSIDE onWrapperReady: the first frame after the release is already masked
        assertMainMasked(runtime.secure.serve(0));
        // The recovered page publishes under the current page number: the mask gives way to its real set.
        runtime.secure.publish(runtime.secure.page(), "main", 1, 1, new double[] {1, 1, 5, 5});
        final int[] served = runtime.secure.serve(0);
        assertArrayEquals(new int[] {1, 1, 5, 5}, new int[] {served[2], served[3], served[4], served[5]});
    }

    @Test
    public void aGiveUpWhileNoChannelHasArrivedIsAppliedWhenItDoes() {
        final FakeSdk late = new FakeSdk();
        final WrapperRuntime fresh = TestSupport.runtime(new FakeEnv(), late);
        fresh.registry.startWatchingHold();
        assertTrue(fresh.abandonStartupHold(false) > 0);
        fresh.registry.register(WrapperIdentity.initial());
        verify(late.channels.get(0), times(1)).onWrapperReady();
    }
}
