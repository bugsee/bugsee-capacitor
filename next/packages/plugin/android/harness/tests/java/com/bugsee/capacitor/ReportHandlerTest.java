package com.bugsee.capacitor;

import com.bugsee.capacitor.TestSupport.FakeEmitter;
import com.bugsee.capacitor.TestSupport.FakeEnv;
import com.bugsee.capacitor.TestSupport.FakeSdk;
import com.bugsee.library.contracts.internal.BugseeWrapper;
import com.bugsee.library.contracts.options.IssueType;
import com.bugsee.library.contracts.reporting.Attachment;
import com.bugsee.library.contracts.reporting.Report;

import org.junit.Before;
import org.junit.Test;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The report handler (A52) on the Android side: the SDK's callbacks complete exactly once and never block, a handler that cannot be run to its end
 * leaves the report stripped of video and attachments, nothing is touched when no handler is set. No SDK is launched.
 */
public class ReportHandlerTest {
    private static final class ManualScheduler implements BridgeOps.Scheduler {
        final List<Runnable> tasks = new ArrayList<>();
        final List<Long> delays = new ArrayList<>();
        boolean refuse;
        int cancels;

        @Override
        public Runnable schedule(final Runnable task, final long delayMs) {
            if (refuse) {
                throw new IllegalStateException("x");
            }
            tasks.add(task);
            delays.add(delayMs);
            return () -> cancels++;
        }

        void fire(final int index) {
            tasks.get(index).run();
        }
    }

    private static final String LIVE = ReportHandlerPipeline.LIVE_HANDLER_THREAD;

    private ReportHandlerState state;
    private ManualScheduler scheduler;
    private final List<String[]> emitted = new ArrayList<>();
    private boolean emitResult = true;
    private boolean emitThrows;
    private int page = 1;
    private ReportHandlerPipeline pipeline;
    private Integer seconds;
    private long nowMs;

    @Before
    public void setUp() {
        state = new ReportHandlerState();
        scheduler = new ManualScheduler();
        pipeline = new ReportHandlerPipeline(state, () -> page, (handle, phase, reportId, type, deadlineMs) -> {
            if (emitThrows) {
                throw new IllegalStateException("x");
            }
            emitted.add(new String[] {handle, phase, reportId, type, Long.toString(deadlineMs)});
            return emitResult;
        }, scheduler);
        pipeline.setOptionSeconds(() -> seconds);
        pipeline.setClock(() -> nowMs);
    }

    private static Report report(final String id, final IssueType type) {
        final Report report = mock(Report.class);
        when(report.getId()).thenReturn(id);
        when(report.getType()).thenReturn(type);
        when(report.getAttachments()).thenReturn(new ArrayList<Attachment>());
        return report;
    }

    private void handler(final boolean before, final boolean after) {
        pipeline.setPhases(before, after);
    }

    private static void assertStripped(final Report report) {
        verify(report).setVideoIncluded(false);
        verify(report).clearAttachments();
    }

    // ---- pass-through -------------------------------------------------------------------------------

    @Test
    public void withNoHandlerNothingIsRunTouchedOrEmitted() {
        final Report report = report("r1", IssueType.Bug);
        final AtomicInteger done = new AtomicInteger();
        for (final boolean after : new boolean[] {false, true}) {
            for (final boolean terminating : new boolean[] {false, true}) {
                pipeline.dispatch(after, report, terminating, done::incrementAndGet, terminating ? "main" : LIVE);
            }
        }
        assertEquals(4, done.get());
        assertTrue(emitted.isEmpty());
        assertTrue(scheduler.tasks.isEmpty());
        verify(report, never()).setVideoIncluded(anyBoolean());
        verify(report, never()).clearAttachments();
    }

    @Test
    public void aPhaseWithNoHandlerPassesThroughWhileTheOtherIsAsked() {
        handler(true, false);
        final Report report = report("r1", IssueType.Bug);
        final AtomicInteger done = new AtomicInteger();
        pipeline.dispatch(true, report, true, done::incrementAndGet, "main"); // after: no handler, even terminating
        assertEquals(1, done.get());
        verify(report, never()).clearAttachments();
        pipeline.dispatch(false, report, false, done::incrementAndGet, LIVE);
        assertEquals(1, done.get()); // waiting for JS
        assertEquals(1, emitted.size());
    }

    @Test
    public void aNullReportOrNullCompletionNeverThrows() {
        handler(true, true);
        final AtomicInteger done = new AtomicInteger();
        pipeline.dispatch(false, null, false, done::incrementAndGet, LIVE);
        assertEquals(1, done.get());
        pipeline.dispatch(false, report("r", IssueType.Bug), true, null, "x"); // stripped, nothing to complete
    }

    // ---- the live path --------------------------------------------------------------------------------

    @Test
    public void theLivePathAsksJsWithTheDeliveryAndCompletesOnceWhenJsAnswers() {
        handler(true, true);
        final Report report = report("r1", IssueType.Crash);
        final AtomicInteger done = new AtomicInteger();
        pipeline.dispatch(true, report, false, done::incrementAndGet, LIVE);
        assertEquals(0, done.get());
        assertEquals(1, emitted.size());
        assertEquals("rh-1|after|r1|crash|20000", String.join("|", emitted.get(0)));
        pipeline.complete("rh-1", false);
        assertEquals(1, done.get());
        verify(report, never()).setVideoIncluded(anyBoolean());
        verify(report, never()).clearAttachments();
        assertEquals(1, scheduler.cancels);
        pipeline.complete("rh-1", false); // a second answer is ignored
        pipeline.complete("rh-1", true);
        scheduler.fire(0); // and so is the deadline
        assertEquals(1, done.get());
        verify(report, never()).clearAttachments();
        assertEquals(0, pipeline.pendingCount());
    }

    @Test
    public void handlesAreNumberedAndNeverReused() {
        handler(true, true);
        for (int i = 0; i < 3; i++) {
            pipeline.dispatch(false, report("r" + i, IssueType.Bug), false, () -> { }, LIVE);
            pipeline.complete("rh-" + (i + 1), false);
        }
        assertEquals("rh-3", emitted.get(2)[0]);
    }

    @Test
    public void aFailedHandlerUploadsTheReportStrippedAndTheAfterPhaseStripsAgainWithoutAsking() {
        handler(true, true);
        final Report report = report("r1", IssueType.Bug);
        final AtomicInteger done = new AtomicInteger();
        pipeline.dispatch(false, report, false, done::incrementAndGet, LIVE);
        pipeline.complete("rh-1", true);
        assertEquals(1, done.get());
        assertStripped(report);
        pipeline.dispatch(true, report, false, done::incrementAndGet, LIVE);
        assertEquals(2, done.get());
        assertEquals(1, emitted.size()); // not asked again
        verify(report, times(2)).clearAttachments();
        verify(report, times(2)).setVideoIncluded(false);
    }

    @Test
    public void aReportThatFailedInItsBeforePhaseIsStrippedAgainInAnAfterPhaseThatHasNoHandler() {
        handler(true, false);
        final Report report = report("r1", IssueType.Bug);
        final AtomicInteger done = new AtomicInteger();
        pipeline.dispatch(false, report, false, done::incrementAndGet, LIVE);
        pipeline.complete("rh-1", true);
        pipeline.dispatch(true, report, false, done::incrementAndGet, LIVE);
        assertEquals(2, done.get());
        assertEquals(1, emitted.size());
        verify(report, times(2)).clearAttachments();
        final Report other = report("r2", IssueType.Bug);
        pipeline.dispatch(true, other, false, done::incrementAndGet, LIVE); // a report that did not fail is left alone
        verify(other, never()).clearAttachments();
    }

    @Test
    public void theMemoryOfFailedReportsIsBounded() {
        handler(true, true);
        for (int i = 0; i < ReportHandlerPipeline.FAILED_MEMORY + 1; i++) {
            pipeline.dispatch(false, report("r" + i, IssueType.Bug), false, () -> { }, LIVE);
            pipeline.complete("rh-" + (i + 1), true);
        }
        final int asked = emitted.size();
        pipeline.dispatch(true, report("r0", IssueType.Bug), false, () -> { }, LIVE); // the oldest was forgotten: asked again
        assertEquals(asked + 1, emitted.size());
        pipeline.dispatch(true, report("r" + ReportHandlerPipeline.FAILED_MEMORY, IssueType.Bug), false, () -> { }, LIVE); // the newest is remembered
        assertEquals(asked + 1, emitted.size());
    }

    @Test
    public void theDeadlineStripsAndCompletesOnceAndALateAnswerIsIgnored() {
        handler(true, false);
        final Report report = report("r1", IssueType.Bug);
        final AtomicInteger done = new AtomicInteger();
        pipeline.dispatch(false, report, false, done::incrementAndGet, LIVE);
        assertEquals(Collections.singletonList(20_000L), scheduler.delays);
        scheduler.fire(0);
        assertEquals(1, done.get());
        assertStripped(report);
        pipeline.complete("rh-1", false);
        scheduler.fire(0);
        assertEquals(1, done.get());
        assertNull(pipeline.apply("rh-1", r -> Outcome.ok())); // no edit lands after the completion
        assertFalse(pipeline.isLive("rh-1"));
    }

    @Test
    public void theDeadlineFollowsTheSdkOptionLessAThird() {
        assertEquals(20_000L, ReportHandlerPipeline.liveDeadlineMs(null));
        assertEquals(20_000L, ReportHandlerPipeline.liveDeadlineMs(0));
        assertEquals(20_000L, ReportHandlerPipeline.liveDeadlineMs(-5));
        assertEquals(20_000L, ReportHandlerPipeline.liveDeadlineMs(30));
        assertEquals(20_000L, ReportHandlerPipeline.liveDeadlineMs(60)); // never more than the default window
        assertEquals(8_000L, ReportHandlerPipeline.liveDeadlineMs(12));
        assertEquals(1_334L, ReportHandlerPipeline.liveDeadlineMs(2));
        assertEquals(ReportHandlerPipeline.UNPARSEABLE_DEADLINE_MS, ReportHandlerPipeline.liveDeadlineMs(ReportHandlerPipeline.OPTION_UNPARSEABLE));
        assertEquals(20_000L, ReportHandlerPipeline.liveDeadlineMs(Integer.MAX_VALUE));
        assertEquals(10_000L, ReportHandlerPipeline.marginMs(100_000L));
        assertEquals(1_000L, ReportHandlerPipeline.marginMs(3_000L));
    }

    @Test
    public void theOptionIsReadForEveryDeliveryAndAnUnreadableOneIsTheDefault() {
        handler(true, false);
        seconds = 12;
        pipeline.dispatch(false, report("r1", IssueType.Bug), false, () -> { }, LIVE);
        assertEquals("8000", emitted.get(0)[4]);
        pipeline.setOptionSeconds(() -> {
            throw new IllegalStateException("x");
        });
        pipeline.dispatch(false, report("r2", IssueType.Bug), false, () -> { }, LIVE);
        assertEquals("20000", emitted.get(1)[4]);
    }

    @Test
    public void aLongBurstOfBackToBackDeliveriesStartsANewRunInsteadOfRunningOutOfWindow() {
        handler(true, false);
        final AtomicInteger done = new AtomicInteger();
        long lowest = Long.MAX_VALUE;
        // 60 reports one after another, each entered 500 ms after the last one ended, each answered in 500 ms: one unbroken line for 60 s
        for (int i = 0; i < 60; i++) {
            nowMs = i * 1_000L;
            final int before = emitted.size();
            pipeline.dispatch(false, report("b" + i, IssueType.Bug), false, done::incrementAndGet, LIVE);
            assertEquals("report " + i + " was asked", before + 1, emitted.size());
            lowest = Math.min(lowest, Long.parseLong(emitted.get(before)[4]));
            nowMs += 500;
            pipeline.complete("rh-" + (i + 1), false);
        }
        assertEquals(60, done.get());
        assertTrue("the lowest window was " + lowest + " ms, expected at least 10000", lowest >= 10_000L);
    }

    @Test
    public void aRunThatIsStillInFlightIsNotCutShort() {
        handler(true, false);
        pipeline.dispatch(false, report("a", IssueType.Bug), false, () -> { }, LIVE); // t = 0
        nowMs = 11_000;
        pipeline.dispatch(false, report("b", IssueType.Bug), false, () -> { }, LIVE); // the first is still out: this one waited behind it
        assertEquals("9000", emitted.get(1)[4]);
    }

    @Test
    public void aSlowAnsweredDeliveryStillCostsTheNextOneItsWaitInTheLine() {
        handler(true, false);
        pipeline.dispatch(false, report("a", IssueType.Bug), false, () -> { }, LIVE); // t = 0
        nowMs = 15_000;
        pipeline.complete("rh-1", false); // answered in time, but the next report has been queued behind it since the start
        nowMs = 15_100;
        pipeline.dispatch(false, report("b", IssueType.Bug), false, () -> { }, LIVE);
        assertEquals("4900", emitted.get(1)[4]);
    }

    @Test
    public void theBurstCapScalesWithAShorterOption() {
        handler(true, false);
        seconds = 12; // an 8 s window
        long lowest = Long.MAX_VALUE;
        for (int i = 0; i < 40; i++) {
            nowMs = i * 1_000L;
            final int before = emitted.size();
            pipeline.dispatch(false, report("s" + i, IssueType.Bug), false, () -> { }, LIVE);
            assertEquals("report " + i + " was asked", before + 1, emitted.size());
            lowest = Math.min(lowest, Long.parseLong(emitted.get(before)[4]));
            nowMs += 500;
            pipeline.complete("rh-" + (i + 1), false);
        }
        assertTrue("the lowest window was " + lowest + " ms, expected at least 4000", lowest >= 4_000L);
    }

    @Test
    public void aFailedDeliveryKeepsTheRunGoingForTheNextOne() {
        handler(true, false);
        pipeline.dispatch(false, report("a", IssueType.Bug), false, () -> { }, LIVE);
        nowMs = 12_000;
        pipeline.complete("rh-1", true); // JS answered failed: the report is stripped, the run is not cut
        nowMs = 12_100;
        pipeline.dispatch(false, report("b", IssueType.Bug), false, () -> { }, LIVE);
        assertEquals("7900", emitted.get(1)[4]);
    }

    @Test
    public void aWindowTooShortForARoundTripIsNotOfferedToJs() {
        handler(true, false);
        seconds = 1; // 1000 less a third is 667 ms
        final Report report = report("r1", IssueType.Bug);
        final AtomicInteger done = new AtomicInteger();
        pipeline.dispatch(false, report, false, done::incrementAndGet, LIVE);
        assertEquals(1, done.get());
        assertTrue(emitted.isEmpty());
        assertStripped(report);
    }

    @Test
    public void aDeliveryThatFollowsAnotherStraightAwayHasWhatIsLeftOfTheWindow() {
        handler(true, true);
        final AtomicInteger done = new AtomicInteger();
        pipeline.dispatch(false, report("a", IssueType.Bug), false, done::incrementAndGet, LIVE); // t = 0: the whole window
        assertEquals("20000", emitted.get(0)[4]);
        nowMs = 5_000;
        pipeline.complete("rh-1", false);
        nowMs = 5_100; // the SDK's next callback was waiting in the line behind the first
        pipeline.dispatch(false, report("b", IssueType.Bug), false, done::incrementAndGet, LIVE);
        assertEquals("14900", emitted.get(1)[4]);
        assertEquals(14_900L, (long) scheduler.delays.get(1));
        nowMs = 5_200;
        pipeline.complete("rh-2", false);
        nowMs = 5_300;
        pipeline.dispatch(false, report("c", IssueType.Bug), false, done::incrementAndGet, LIVE);
        assertEquals("14700", emitted.get(2)[4]); // still the same run of the line
        nowMs = 5_400;
        pipeline.complete("rh-3", false);
        nowMs = 5_400 + ReportHandlerPipeline.CHAIN_GAP_MS; // a quiet moment: the line was empty, so this one starts a fresh window
        pipeline.dispatch(false, report("d", IssueType.Bug), false, done::incrementAndGet, LIVE);
        assertEquals("20000", emitted.get(3)[4]);
    }

    @Test
    public void theAfterPhaseOfTheReportThatJustEndedStartsAWindowOfItsOwn() {
        handler(true, true);
        pipeline.dispatch(false, report("a", IssueType.Bug), false, () -> { }, LIVE);
        nowMs = 15_000;
        pipeline.complete("rh-1", false);
        nowMs = 15_100;
        pipeline.dispatch(true, report("a", IssueType.Bug), false, () -> { }, LIVE); // it was not in the line while its before phase ran
        assertEquals("20000", emitted.get(1)[4]);
        pipeline.complete("rh-2", false);
        nowMs = 15_200;
        pipeline.dispatch(true, report("b", IssueType.Bug), false, () -> { }, LIVE); // another report's after phase joins the run that began at 15100
        assertEquals("19900", emitted.get(2)[4]);
    }

    @Test
    public void aDeliveryWhoseWindowIsUsedUpByTheOnesBeforeItIsStrippedNotAsked() {
        handler(true, true);
        final AtomicInteger done = new AtomicInteger();
        pipeline.dispatch(false, report("a", IssueType.Bug), false, done::incrementAndGet, LIVE);
        nowMs = 20_000;
        scheduler.fire(0); // JS never answered: stripped at the deadline
        assertEquals(1, done.get());
        final Report b = report("b", IssueType.Bug);
        pipeline.dispatch(false, b, false, done::incrementAndGet, LIVE); // queued behind a: the SDK's own bound for b is about to end
        assertEquals(2, done.get());
        assertEquals(1, emitted.size());
        assertStripped(b);
        pipeline.dispatch(true, b, false, done::incrementAndGet, LIVE); // and its after phase is not asked either
        assertEquals(3, done.get());
        assertEquals(1, emitted.size());
    }

    @Test
    public void aReportStrippedWithoutAskingIsNotOfferedToJsInItsAfterPhase() {
        handler(true, true);
        final AtomicInteger done = new AtomicInteger();
        final Report report = report("r1", IssueType.Bug);
        page = 2; // a reload: the new page has not set the handler yet
        pipeline.dispatch(false, report, false, done::incrementAndGet, LIVE);
        handler(true, true); // the new page sets it
        pipeline.dispatch(true, report, false, done::incrementAndGet, LIVE);
        assertEquals(2, done.get());
        assertTrue(emitted.isEmpty());
        verify(report, times(2)).clearAttachments();
        for (final boolean terminating : new boolean[] {true, false}) {
            final Report other = report(terminating ? "t" : "m", IssueType.Crash);
            pipeline.dispatch(false, other, terminating, done::incrementAndGet, terminating ? LIVE : "main");
            pipeline.dispatch(true, other, false, done::incrementAndGet, LIVE);
            assertEquals(0, emitted.size());
            verify(other, times(2)).clearAttachments();
        }
    }

    // ---- the paths where JS is not asked ------------------------------------------------------------------

    @Test
    public void aTerminatingCallbackIsStrippedAtOnceWithoutAskingJs() {
        handler(true, true);
        final Report report = report("r1", IssueType.Crash);
        final AtomicInteger done = new AtomicInteger();
        pipeline.dispatch(false, report, true, done::incrementAndGet, LIVE);
        assertEquals(1, done.get());
        assertTrue(emitted.isEmpty());
        assertStripped(report);
    }

    @Test
    public void aCallbackOnAThreadTheSdkDoesNotWaitOnIsStrippedWithoutAskingJs() {
        handler(true, true);
        for (final String thread : new String[] {"main", "bugsee-report-handler-bounded", "", null}) {
            final Report report = report("r1", IssueType.Crash);
            final AtomicInteger done = new AtomicInteger();
            pipeline.dispatch(false, report, false, done::incrementAndGet, thread);
            assertEquals(1, done.get());
            assertStripped(report);
        }
        assertTrue(emitted.isEmpty());
    }

    @Test
    public void aHandlerSetByAPageThatIsGoneIsNotAskedForAnything() {
        handler(true, true);
        page = 2; // a reload: the new page has not set the handler
        final Report report = report("r1", IssueType.Bug);
        final AtomicInteger done = new AtomicInteger();
        pipeline.dispatch(false, report, false, done::incrementAndGet, LIVE);
        assertEquals(1, done.get());
        assertTrue(emitted.isEmpty());
        assertStripped(report);
        handler(true, true); // the new page sets it
        pipeline.dispatch(false, report("r2", IssueType.Bug), false, done::incrementAndGet, LIVE);
        assertEquals(1, emitted.size());
    }

    @Test
    public void aMarkerFromTheRunBeforeStripsUntilJsSetsTheHandler() {
        final ReportHandlerState fresh = new ReportHandlerState();
        final int[] saved = {ReportHandlerState.BEFORE};
        fresh.attach(new ReportHandlerState.Marker() {
            @Override
            public int load() {
                return saved[0];
            }

            @Override
            public void save(final int phases) {
                saved[0] = phases;
            }
        });
        final ReportHandlerPipeline early = new ReportHandlerPipeline(fresh, () -> 1, (h, p, r, t, d) -> true, scheduler);
        final Report report = report("r1", IssueType.Crash);
        final AtomicInteger done = new AtomicInteger();
        early.dispatch(false, report, false, done::incrementAndGet, LIVE);
        assertEquals(1, done.get());
        assertStripped(report); // a handler existed, JS is not up: nothing redacted may leak
        final Report other = report("r2", IssueType.Crash);
        early.dispatch(true, other, false, done::incrementAndGet, LIVE); // the run before had no after handler
        assertEquals(2, done.get());
        verify(other, never()).clearAttachments();
        early.dispatch(true, report, false, done::incrementAndGet, LIVE); // but the report that was stripped stays stripped
        assertEquals(3, done.get());
        verify(report, times(2)).clearAttachments();
        early.setPhases(false, true); // JS is up and sets it: saved for the next run
        assertEquals(ReportHandlerState.AFTER, saved[0]);
    }

    private static ReportHandlerState.Marker saving(final int[] saved) {
        return new ReportHandlerState.Marker() {
            @Override
            public int load() {
                return saved[0];
            }

            @Override
            public void save(final int phases) {
                saved[0] = phases;
            }
        };
    }

    @Test
    public void theGraceAfterAJsLaunchClearsAHandlerThePageDidNotSetAndKeepsOneItDid() {
        final ReportHandlerState fresh = new ReportHandlerState();
        final int[] saved = {ReportHandlerState.BEFORE | ReportHandlerState.AFTER};
        fresh.attach(saving(saved));
        fresh.phases(); // the read of the run before has finished
        assertEquals(3, fresh.phases());
        fresh.clearUnless(1, fresh.setCount());
        assertEquals(0, fresh.phases());
        assertEquals(0, saved[0]);
        fresh.set(ReportHandlerState.BEFORE, 1);
        fresh.clearUnless(1, 0); // the page set a handler in the grace: kept
        assertEquals(ReportHandlerState.BEFORE, fresh.phases());
        assertEquals(ReportHandlerState.BEFORE, saved[0]);
        fresh.clearUnless(2, fresh.setCount()); // a launch of a page that has not set it
        assertEquals(0, fresh.phases());
        assertEquals(0, saved[0]);
    }

    @Test
    public void aJsLaunchKeepsTheHandlerOfTheRunBeforeUntilTheGraceEnds() {
        final int[] saved = {ReportHandlerState.BEFORE};
        final ReportHandlerState fresh = new ReportHandlerState();
        fresh.attach(saving(saved));
        fresh.phases(); // the read of the run before has finished
        final ReportHandlerPipeline late = new ReportHandlerPipeline(fresh, () -> 1, (h, p, r, t, d) -> true, scheduler);
        late.jsLaunch();
        assertEquals(Collections.singletonList(ReportHandlerPipeline.LAUNCH_GRACE_MS), scheduler.delays);
        final Report recovered = report("r1", IssueType.Crash);
        final AtomicInteger done = new AtomicInteger();
        late.dispatch(false, recovered, false, done::incrementAndGet, LIVE); // launch, then setReportHandler: this one comes in between
        assertEquals(1, done.get());
        assertStripped(recovered);
        late.setPhases(true, false); // the page sets its handler within the grace
        scheduler.fire(0);
        assertEquals(ReportHandlerState.BEFORE, fresh.phases());
        assertEquals(ReportHandlerState.BEFORE, saved[0]);

        final int[] savedTwo = {ReportHandlerState.BEFORE};
        final ReportHandlerState none = new ReportHandlerState();
        none.attach(saving(savedTwo));
        none.phases(); // the read of the run before has finished
        final ReportHandlerPipeline removed = new ReportHandlerPipeline(none, () -> 1, (h, p, r, t, d) -> true, scheduler);
        removed.jsLaunch(); // the app no longer sets a handler
        scheduler.fire(1);
        assertEquals(0, none.phases());
        assertEquals(0, savedTwo[0]);
    }

    @Test
    public void aPageThatIsReloadedIntoDuringTheGraceKeepsTheHandlerItSet() {
        final int[] saved = {ReportHandlerState.BEFORE};
        final ReportHandlerState fresh = new ReportHandlerState();
        fresh.attach(saving(saved));
        fresh.phases(); // the read of the run before has finished
        final int[] page = {1};
        final ReportHandlerPipeline reloaded = new ReportHandlerPipeline(fresh, () -> page[0], (h, p, r, t, d) -> true, scheduler);
        reloaded.jsLaunch(); // page 1 launches without having set a handler yet
        page[0] = 2; // a reload (a login redirect, say) inside the grace
        reloaded.setPhases(true, true);
        reloaded.jsLaunch(); // page 2 launches too
        scheduler.fire(0); // the grace of page 1 ends: page 2 has set a handler since, so it stays
        assertEquals(3, fresh.phases());
        assertEquals(3, saved[0]);
        scheduler.fire(1);
        assertEquals(3, fresh.phases());
    }

    @Test
    public void aSchedulerThatRefusesTheGraceClearsAtOnce() {
        final int[] saved = {3};
        final ReportHandlerState fresh = new ReportHandlerState();
        fresh.attach(saving(saved));
        assertEquals(3, fresh.phases()); // the read of the run before has finished
        final ReportHandlerPipeline refusing = new ReportHandlerPipeline(fresh, () -> 1, (h, p, r, t, d) -> true, (task, delayMs) -> {
            throw new IllegalStateException("x");
        });
        refusing.jsLaunch();
        assertEquals(0, fresh.phases());
        assertEquals(0, saved[0]); // and the clearing was written
    }

    @Test(timeout = 20_000)
    public void theGraceDoesNotClearWhileTheFileIsStillBeingRead() throws Exception {
        final CountDownLatch release = new CountDownLatch(1);
        final CountDownLatch readDone = new CountDownLatch(1);
        final int[] saved = {-1};
        final ReportHandlerState fresh = new ReportHandlerState();
        fresh.attach(new ReportHandlerState.Marker() {
            @Override
            public int load() {
                try {
                    release.await();
                } catch (final InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                try {
                    return ReportHandlerState.BEFORE | ReportHandlerState.AFTER;
                } finally {
                    readDone.countDown();
                }
            }

            @Override
            public void save(final int phases) {
                saved[0] = phases;
            }
        });
        fresh.clearUnless(1, fresh.setCount()); // returns at once, clearing nothing: what the file holds is not known yet
        assertEquals(-1, saved[0]);
        release.countDown();
        assertTrue(readDone.await(5, TimeUnit.SECONDS));
        assertEquals(ReportHandlerState.BEFORE | ReportHandlerState.AFTER, fresh.phases()); // nothing was cleared, the kept value is loaded
        fresh.clearUnless(1, fresh.setCount()); // a later grace that finds the read done does clear it
        assertEquals(0, fresh.phases());
        assertEquals(0, saved[0]);
    }

    @Test(timeout = 20_000)
    public void aSetMadeWhileTheFileIsBeingReadIsFinalAndIsWhatIsSaved() throws Exception {
        final CountDownLatch release = new CountDownLatch(1);
        final int[] saved = {-1};
        final ReportHandlerState fresh = new ReportHandlerState();
        fresh.attach(new ReportHandlerState.Marker() {
            @Override
            public int load() {
                try {
                    release.await();
                } catch (final InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                return ReportHandlerState.BEFORE | ReportHandlerState.AFTER;
            }

            @Override
            public void save(final int phases) {
                saved[0] = phases;
            }
        });
        final long start = System.nanoTime();
        fresh.set(ReportHandlerState.BEFORE, 1);
        assertEquals(ReportHandlerState.BEFORE, fresh.phases()); // JS has spoken: no wait, no safe-side guess
        assertEquals(ReportHandlerState.BEFORE, saved[0]);
        assertTrue((System.nanoTime() - start) / 1_000_000L < ReportHandlerState.LOAD_WAIT_MS);
        release.countDown();
        Thread.sleep(100);
        assertEquals(ReportHandlerState.BEFORE, fresh.phases()); // the late read does not overwrite it
    }

    @Test(timeout = 20_000)
    public void attachReturnsAtOnceAndTheFileIsReadOffTheCallingThread() throws Exception {
        final CountDownLatch inLoad = new CountDownLatch(1);
        final CountDownLatch release = new CountDownLatch(1);
        final String[] loadThread = new String[1];
        final ReportHandlerState fresh = new ReportHandlerState();
        fresh.attach(new ReportHandlerState.Marker() {
            @Override
            public int load() {
                loadThread[0] = Thread.currentThread().getName();
                inLoad.countDown();
                try {
                    release.await();
                } catch (final InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                return ReportHandlerState.AFTER;
            }

            @Override
            public void save(final int phases) {
            }
        }); // returns although the read is blocked: the main thread never waits for the disk
        assertTrue(inLoad.await(5, TimeUnit.SECONDS));
        assertEquals("bugsee-report-handler-marker", loadThread[0]);
        release.countDown();
        assertEquals(ReportHandlerState.AFTER, fresh.phases()); // a callback waits for the read to finish
    }

    @Test(timeout = 20_000)
    public void aCallbackThatCannotGetTheFileInTimeTakesTheSafeSide() throws Exception {
        final CountDownLatch release = new CountDownLatch(1);
        final ReportHandlerState fresh = new ReportHandlerState();
        fresh.attach(new ReportHandlerState.Marker() {
            @Override
            public int load() {
                try {
                    release.await();
                } catch (final InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                return 0;
            }

            @Override
            public void save(final int phases) {
            }
        });
        assertEquals(ReportHandlerState.BEFORE | ReportHandlerState.AFTER, fresh.phases()); // after the wait: a handler may exist
        release.countDown();
    }

    @Test
    public void aMarkerThatThrowsNeverBreaksTheState() {
        final ReportHandlerState fresh = new ReportHandlerState();
        fresh.attach(new ReportHandlerState.Marker() {
            @Override
            public int load() {
                throw new IllegalStateException("x");
            }

            @Override
            public void save(final int phases) {
                throw new IllegalStateException("x");
            }
        });
        assertEquals(0, fresh.phases());
        fresh.set(3, 1);
        assertEquals(3, fresh.phases());
        assertTrue(fresh.registeredOn(1));
        assertFalse(fresh.registeredOn(2));
        fresh.attach(null);
    }

    @Test
    public void noListenerAnEmitThatThrowsOrATimerThatRefusesStripAndCompleteOnce() {
        handler(true, true);
        final AtomicInteger done = new AtomicInteger();
        emitResult = false;
        final Report a = report("a", IssueType.Bug);
        pipeline.dispatch(false, a, false, done::incrementAndGet, LIVE);
        assertStripped(a);
        emitResult = true;
        emitThrows = true;
        final Report b = report("b", IssueType.Bug);
        pipeline.dispatch(false, b, false, done::incrementAndGet, LIVE);
        assertStripped(b);
        emitThrows = false;
        scheduler.refuse = true;
        final Report c = report("c", IssueType.Bug);
        pipeline.dispatch(false, c, false, done::incrementAndGet, LIVE);
        assertStripped(c);
        assertEquals(3, done.get());
        assertEquals(0, pipeline.pendingCount());
        scheduler.refuse = false;
        for (final Runnable task : new ArrayList<>(scheduler.tasks)) {
            task.run(); // the deadlines of the first two fire later: nothing runs twice
        }
        assertEquals(3, done.get());
    }

    @Test
    public void aSchedulerThatRunsAtOnceEndsTheDeliveryBeforeAnythingIsSent() {
        handler(true, true);
        final ReportHandlerPipeline inline = new ReportHandlerPipeline(state, () -> page, (h, p, r, t, d) -> {
            emitted.add(new String[] {h});
            return true;
        }, (task, delayMs) -> {
            task.run();
            return () -> { };
        });
        final Report report = report("r1", IssueType.Bug);
        final AtomicInteger done = new AtomicInteger();
        inline.dispatch(false, report, false, done::incrementAndGet, LIVE);
        assertEquals(1, done.get());
        assertTrue(emitted.isEmpty());
        assertStripped(report);
    }

    @Test
    public void theNumberOfDeliveriesInFlightIsBounded() {
        handler(true, true);
        final AtomicInteger done = new AtomicInteger();
        for (int i = 0; i < ReportHandlerPipeline.MAX_PENDING; i++) {
            pipeline.dispatch(false, report("r" + i, IssueType.Bug), false, done::incrementAndGet, LIVE);
        }
        assertEquals(0, done.get());
        final Report over = report("over", IssueType.Bug);
        pipeline.dispatch(false, over, false, done::incrementAndGet, LIVE);
        assertEquals(1, done.get());
        assertStripped(over);
    }

    @Test
    public void anUnexpectedFailureInsideStillStripsAndCompletesOnce() {
        handler(true, true);
        final ReportHandlerPipeline broken = new ReportHandlerPipeline(state, () -> {
            throw new IllegalStateException("x");
        }, (h, p, r, t, d) -> true, scheduler);
        final Report report = report("r1", IssueType.Bug);
        final AtomicInteger done = new AtomicInteger();
        broken.dispatch(false, report, false, done::incrementAndGet, LIVE);
        assertEquals(1, done.get());
        assertStripped(report);
    }

    @Test
    public void aCompletionThatThrowsNeverEscapes() {
        handler(true, true);
        pipeline.dispatch(false, report("r1", IssueType.Bug), true, () -> {
            throw new IllegalStateException("x");
        }, "main");
        pipeline.dispatch(false, report("r2", IssueType.Bug), false, () -> {
            throw new IllegalStateException("x");
        }, LIVE);
        pipeline.complete("rh-1", false);
    }

    @Test
    public void aPageStartEndsEveryDeliveryInFlightStripped() {
        handler(true, true);
        final Report a = report("a", IssueType.Bug);
        final Report b = report("b", IssueType.Bug);
        final AtomicInteger done = new AtomicInteger();
        pipeline.dispatch(false, a, false, done::incrementAndGet, LIVE);
        pipeline.dispatch(false, b, false, done::incrementAndGet, LIVE);
        pipeline.pageStarted();
        assertEquals(2, done.get());
        assertStripped(a);
        assertStripped(b);
        assertEquals(0, pipeline.pendingCount());
        pipeline.pageStarted();
        assertEquals(2, done.get());
    }

    @Test
    public void aPageThatStartsBetweenTheCheckAndThePublicationEndsTheDeliveryStripped() {
        final ReportHandlerState fresh = new ReportHandlerState();
        fresh.set(ReportHandlerState.BEFORE | ReportHandlerState.AFTER, 1);
        final AtomicInteger reads = new AtomicInteger();
        final AtomicInteger emitted = new AtomicInteger();
        // the first reading of the page is the one the registration is checked against; any later one finds the page started
        final ReportHandlerPipeline racing = new ReportHandlerPipeline(fresh, () -> reads.getAndIncrement() == 0 ? 1 : 2, (h, p, r, t, d) -> {
            emitted.incrementAndGet();
            return true;
        }, (task, delayMs) -> () -> {
        });
        final Report report = report("race", IssueType.Bug);
        final AtomicInteger done = new AtomicInteger();
        racing.dispatch(false, report, false, done::incrementAndGet, LIVE);
        assertEquals(1, done.get());
        assertEquals(0, emitted.get());
        assertStripped(report);
        assertEquals(0, racing.pendingCount());
    }

    // ---- the strip -------------------------------------------------------------------------------------

    @Test
    public void theStripTriesEachStepEvenWhenTheOtherThrowsAndReadsBack() {
        final Report videoThrows = report("a", IssueType.Bug);
        org.mockito.Mockito.doThrow(new IllegalStateException("x")).when(videoThrows).setVideoIncluded(false);
        assertFalse(ReportHandlerPipeline.strip(videoThrows));
        verify(videoThrows).clearAttachments();

        final Report attachmentsThrow = report("b", IssueType.Bug);
        org.mockito.Mockito.doThrow(new IllegalStateException("x")).when(attachmentsThrow).clearAttachments();
        assertFalse(ReportHandlerPipeline.strip(attachmentsThrow));
        verify(attachmentsThrow).setVideoIncluded(false);

        final Report videoStays = report("c", IssueType.Bug);
        when(videoStays.isVideoIncluded()).thenReturn(true);
        assertFalse(ReportHandlerPipeline.strip(videoStays));

        final Report attachmentStays = report("d", IssueType.Bug);
        when(attachmentStays.getAttachments()).thenReturn(Collections.singletonList(mock(Attachment.class)));
        assertFalse(ReportHandlerPipeline.strip(attachmentStays));

        assertTrue(ReportHandlerPipeline.strip(report("e", IssueType.Bug)));
    }

    // ---- edits, under the delivery's lock ------------------------------------------------------------------

    @Test
    public void anEditAppliesWhileLiveAndNeverAfterTheCompletion() {
        handler(true, true);
        final Report report = report("r1", IssueType.Bug);
        pipeline.dispatch(false, report, false, () -> { }, LIVE);
        assertTrue(pipeline.isLive("rh-1"));
        final Outcome outcome = pipeline.apply("rh-1", r -> {
            r.setSummary("s");
            return Outcome.ok();
        });
        assertTrue(outcome.isOk());
        verify(report).setSummary("s");
        pipeline.complete("rh-1", false);
        assertNull(pipeline.apply("rh-1", r -> {
            r.setSummary("late");
            return Outcome.ok();
        }));
        verify(report, never()).setSummary("late");
        assertNull(pipeline.apply(null, r -> Outcome.ok()));
        assertFalse(pipeline.isLive(null));
        assertFalse(pipeline.isLive("rh-99"));
    }

    @Test
    public void theDeadlineWaitsForAnEditInProgressSoAnAppliedEditLandsBeforeTheCompletion() throws Exception {
        handler(true, true);
        final Report report = report("r1", IssueType.Bug);
        final List<String> order = Collections.synchronizedList(new ArrayList<>());
        pipeline.dispatch(false, report, false, () -> order.add("completion"), LIVE);
        final CountDownLatch inEdit = new CountDownLatch(1);
        final CountDownLatch release = new CountDownLatch(1);
        final Thread editor = new Thread(() -> pipeline.apply("rh-1", r -> {
            inEdit.countDown();
            try {
                release.await();
            } catch (final InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            order.add("edit");
            return Outcome.ok();
        }));
        editor.start();
        assertTrue(inEdit.await(5, TimeUnit.SECONDS));
        final Thread timer = new Thread(() -> scheduler.fire(0));
        timer.start();
        Thread.sleep(100);
        assertTrue(order.isEmpty()); // the deadline waits for the edit's monitor
        release.countDown();
        editor.join(5000);
        timer.join(5000);
        assertEquals(java.util.Arrays.asList("edit", "completion"), order);
        assertStripped(report);
    }

    @Test
    public void theCompletionRunsExactlyOnceWhenJsAndTheDeadlineRace() throws Exception {
        handler(true, true);
        for (int round = 0; round < 50; round++) {
            final AtomicInteger done = new AtomicInteger();
            final int index = scheduler.tasks.size();
            pipeline.dispatch(false, report("r" + round, IssueType.Bug), false, done::incrementAndGet, LIVE);
            final String handle = emitted.get(emitted.size() - 1)[0];
            final boolean failed = round % 2 == 0;
            final CountDownLatch start = new CountDownLatch(1);
            final Thread js = new Thread(() -> {
                await(start);
                pipeline.complete(handle, failed);
            });
            final Thread timer = new Thread(() -> {
                await(start);
                scheduler.fire(index);
            });
            js.start();
            timer.start();
            start.countDown();
            js.join(5000);
            timer.join(5000);
            assertEquals(1, done.get());
        }
    }

    private static void await(final CountDownLatch latch) {
        try {
            latch.await();
        } catch (final InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    // ---- what is told to JS -----------------------------------------------------------------------------

    @Test
    public void theKindIsTheNameOfTheSdksIssueType() {
        assertEquals("bug", ReportHandlerPipeline.typeOf(report("a", IssueType.Bug)));
        assertEquals("crash", ReportHandlerPipeline.typeOf(report("a", IssueType.Crash)));
        assertEquals("error", ReportHandlerPipeline.typeOf(report("a", IssueType.Error)));
        assertEquals("unknown", ReportHandlerPipeline.typeOf(report("a", null)));
        final Report throwing = mock(Report.class);
        when(throwing.getType()).thenThrow(new IllegalStateException("x"));
        assertEquals("unknown", ReportHandlerPipeline.typeOf(throwing));
    }

    @Test
    public void anUnreadableReportIdIsEmptyAndNeverRemembered() {
        handler(true, true);
        final Report report = mock(Report.class);
        when(report.getId()).thenThrow(new IllegalStateException("x"));
        when(report.getAttachments()).thenReturn(new ArrayList<Attachment>());
        pipeline.dispatch(false, report, false, () -> { }, LIVE);
        assertEquals("", emitted.get(0)[2]);
        pipeline.complete("rh-1", true);
        pipeline.dispatch(true, report, false, () -> { }, LIVE);
        assertEquals(2, emitted.size()); // no id to remember it by: asked again
    }

    @Test
    public void theWaitedForThreadNameIsTheSdksOwn() throws Exception {
        final Class<?> handlers = Class.forName("com.bugsee.library.shared.threading.BugseeHandlers");
        assertEquals(handlers.getField("REPORT_HANDLER_THREAD_NAME").get(null), ReportHandlerPipeline.LIVE_HANDLER_THREAD);
    }

    // ---- through the wrapper, the hub and the glue ---------------------------------------------------------

    private WrapperRuntime runtimeWith(final FakeEmitter emitter, final FakeSdk sdk) {
        final WrapperRuntime runtime = TestSupport.runtime(new FakeEnv(), sdk);
        runtime.hub.setEmitter(emitter);
        runtime.registry.register(WrapperIdentity.initial());
        return runtime;
    }

    @Test
    public void theWrapperHandsTheCallbackToTheRuntimesPipelineWithTheCallingThreadsName() throws Exception {
        final FakeEmitter emitter = new FakeEmitter();
        final FakeSdk sdk = new FakeSdk();
        final WrapperRuntime runtime = runtimeWith(emitter, sdk);
        final BugseeWrapper wrapper = sdk.wrappers.get(0);
        runtime.reportHandlers.setPhases(true, true);
        final Report report = report("r1", IssueType.Error);
        final AtomicInteger done = new AtomicInteger();
        wrapper.onBeforeReportCreated(report, false, done::incrementAndGet); // this test's thread: not the SDK's
        assertEquals(1, done.get());
        assertStripped(report);
        final Report live = report("r2", IssueType.Error);
        final Thread sdkThread = new Thread(() -> wrapper.onAfterReportCreated(live, false, done::incrementAndGet), LIVE);
        sdkThread.start();
        sdkThread.join(5000);
        assertEquals(1, done.get()); // waiting for JS
        assertEquals(1, emitter.handlerEvents.size());
        assertEquals("after", emitter.handlerEvents.get(0)[1]);
        assertEquals("error", emitter.handlerEvents.get(0)[3]);
        runtime.reportHandlers.complete(emitter.handlerEvents.get(0)[0], false);
        assertEquals(2, done.get());
        verify(live, never()).clearAttachments();
    }

    @Test
    public void withoutAListenerTheHubEmitsNothingAndTheReportIsStripped() throws Exception {
        final FakeEmitter emitter = new FakeEmitter();
        emitter.listening = false;
        final FakeSdk sdk = new FakeSdk();
        final WrapperRuntime runtime = runtimeWith(emitter, sdk);
        runtime.reportHandlers.setPhases(true, true);
        final Report report = report("r1", IssueType.Bug);
        final AtomicInteger done = new AtomicInteger();
        final Thread sdkThread = new Thread(() -> sdk.wrappers.get(0).onBeforeReportCreated(report, false, done::incrementAndGet), LIVE);
        sdkThread.start();
        sdkThread.join(5000);
        assertEquals(1, done.get());
        assertTrue(emitter.handlerEvents.isEmpty());
        assertStripped(report);
    }

    @Test
    public void theOpsValidateAndAnswerCodesOnly() {
        final FakeSdk sdk = new FakeSdk();
        final WrapperRuntime runtime = TestSupport.runtime(new FakeEnv(), sdk);
        final BridgeOps ops = new BridgeOps(runtime, null, mock(BridgeOps.SdkPort.class));
        for (final Object[] bad : new Object[][] {{null, true}, {true, null}, {"true", true}, {1, 0}}) {
            assertEquals(Outcome.Reason.INVALID, ops.setReportHandler(bad[0], bad[1]).reason);
        }
        assertEquals(0, runtime.reportHandlers.state().phases());
        assertTrue(ops.setReportHandler(true, false).isOk());
        assertEquals(ReportHandlerState.BEFORE, runtime.reportHandlers.state().phases());
        assertTrue(ops.setReportHandler(false, true).isOk());
        assertEquals(ReportHandlerState.AFTER, runtime.reportHandlers.state().phases());
        assertEquals(Outcome.Reason.INVALID, ops.completeReportHandler(null, false).reason);
        assertEquals(Outcome.Reason.INVALID, ops.completeReportHandler("", false).reason);
        assertEquals(Outcome.Reason.INVALID, ops.completeReportHandler("rh-1", null).reason);
        assertEquals(Outcome.Reason.INVALID, ops.completeReportHandler("rh-1", "false").reason);
        assertTrue(ops.completeReportHandler("rh-404", true).isOk()); // a handle that is gone is not an error
    }

    @Test
    public void theDeadlineReadsTheSdksOptionFromTheLaunchOptions() {
        final FakeSdk sdk = new FakeSdk();
        final WrapperRuntime runtime = TestSupport.runtime(new FakeEnv(), sdk);
        final BridgeOps.SdkPort port = mock(BridgeOps.SdkPort.class);
        new BridgeOps(runtime, null, port);
        final java.util.Map<String, Object> options = new java.util.HashMap<>();
        when(port.getLaunchOptions()).thenAnswer(i -> options);
        final FakeEmitter emitter = new FakeEmitter();
        runtime.hub.setEmitter(emitter);
        runtime.reportHandlers.setPhases(true, true);
        runtime.reportHandlers.setClock(() -> 0L);
        options.put(BridgeOps.HANDLER_TIMEOUT_OPTION, 12);
        runtime.reportHandlers.dispatch(false, report("a", IssueType.Bug), false, () -> { }, LIVE);
        assertEquals("8000", emitter.handlerEvents.get(0)[4]);
        options.put(BridgeOps.HANDLER_TIMEOUT_OPTION, 1.5e12);
        runtime.reportHandlers.dispatch(false, report("c", IssueType.Bug), false, () -> { }, LIVE);
        assertEquals("20000", emitter.handlerEvents.get(1)[4]);
        when(port.getLaunchOptions()).thenReturn(null);
        runtime.reportHandlers.dispatch(false, report("d", IssueType.Bug), false, () -> { }, LIVE);
        assertEquals("20000", emitter.handlerEvents.get(2)[4]);
    }

    @Test
    public void theOptionTypedAsTextIsParsedAndAnUnparseableOneIsAShortWindow() {
        final FakeSdk sdk = new FakeSdk();
        final WrapperRuntime runtime = TestSupport.runtime(new FakeEnv(), sdk);
        final BridgeOps.SdkPort port = mock(BridgeOps.SdkPort.class);
        new BridgeOps(runtime, null, port);
        final java.util.Map<String, Object> options = new java.util.HashMap<>();
        when(port.getLaunchOptions()).thenAnswer(i -> options);
        final FakeEmitter emitter = new FakeEmitter();
        runtime.hub.setEmitter(emitter);
        runtime.reportHandlers.setPhases(true, true);
        runtime.reportHandlers.setClock(() -> 0L);
        final Object[][] cases = {
            {"12", "8000"}, {" 12 ", "8000"}, {"12.0", "8000"}, {"1.2e1", "8000"}, {"60", "20000"}, {"0", "20000"}, {"-3", "20000"},
            {"1e20", "20000"}, {"12.5", "2000"}, // text that is not whole: a short window (a number that is not whole is read as before: the default)
            {"0.5", "2000"}, {"x", "2000"}, {"", "2000"}, {"12s", "2000"}, {"NaN", "2000"}, {"1d", "2000"}, {"0x10", "2000"}, {Boolean.TRUE, "2000"},
        };
        for (int i = 0; i < cases.length; i++) {
            options.put(BridgeOps.HANDLER_TIMEOUT_OPTION, cases[i][0]);
            runtime.reportHandlers.dispatch(false, report("t" + i, IssueType.Bug), false, () -> { }, LIVE);
            assertEquals("option " + cases[i][0], cases[i][1], emitter.handlerEvents.get(i)[4]);
            runtime.reportHandlers.complete("rh-" + (i + 1), false);
        }
    }

    @Test
    public void aJsLaunchKeepsTheKeptHandlerAtOnce() {
        final FakeSdk sdk = new FakeSdk();
        final WrapperRuntime runtime = TestSupport.runtime(new FakeEnv(), sdk);
        final BridgeOps.SdkPort port = mock(BridgeOps.SdkPort.class);
        final BridgeOps ops = new BridgeOps(runtime, null, port);
        ops.endpointSource = c -> null; // the mock Context cannot be read, which refuses a launch (fail closed, A44)
        runtime.reportHandlers.state().attach(saving(new int[] {3}));
        assertEquals(3, runtime.reportHandlers.state().phases());
        final String options = "{\"com.bugsee.option.capture.crash-signals\":3}";
        ops.launch(mock(android.content.Context.class), "TOK", options, o -> { });
        assertEquals(3, runtime.reportHandlers.state().phases()); // the grace has not ended: the page may still set its handler
        ops.setReportHandler(true, false);
        ops.launch(mock(android.content.Context.class), "TOK", options, o -> { });
        assertEquals(ReportHandlerState.BEFORE, runtime.reportHandlers.state().phases());
    }

    @Test
    public void aHandlerHandleTakesTheReadUpdateAndAttachCallsAndNothingElse() {
        handler(true, true);
        final Report report = report("r1", IssueType.Bug);
        when(report.getSummary()).thenReturn("sum");
        pipeline.dispatch(false, report, false, () -> { }, LIVE);
        final CreatedReports registry = new CreatedReports();
        final CreatedReportBridge bridge = new CreatedReportBridge(registry, mock(BridgeOps.SdkPort.class), scheduler, pipeline);
        final Outcome read = bridge.read("rh-1");
        assertTrue(read.isOk());
        assertTrue(String.valueOf(read.result.get("json")).contains("\"summary\":\"sum\""));
        assertTrue(bridge.update("rh-1", "{\"summary\":\"x\",\"videoIncluded\":false}").isOk());
        verify(report).setSummary("x");
        verify(report).setVideoIncluded(false);
        when(report.addAttachment(any(byte[].class), anyString(), any())).thenReturn(mock(Attachment.class));
        assertTrue(bridge.addAttachment("rh-1", "n.txt", "aGk=", null).isOk());
        verify(report).addAttachment(any(byte[].class), anyString(), any());
        assertEquals(Outcome.Reason.INVALID, bridge.update("rh-1", "{\"bogus\":1}").reason);
        assertEquals(Outcome.Reason.INVALID, bridge.addAttachment("rh-1", "", "aGk=", null).reason);
        // not a created report: upload and discard of a handler handle are stale, and nothing is taken from the registry
        assertEquals(Outcome.Reason.STALE, bridge.discard("rh-1").reason);
        final Outcome[] upload = new Outcome[1];
        bridge.upload("rh-1", o -> upload[0] = o);
        assertNotNull(upload[0]);
        assertEquals(Outcome.Reason.STALE, upload[0].reason);
        pipeline.complete("rh-1", false);
        assertEquals(Outcome.Reason.STALE, bridge.read("rh-1").reason);
        assertEquals(Outcome.Reason.STALE, bridge.update("rh-1", "{\"summary\":\"late\"}").reason);
        assertEquals(Outcome.Reason.STALE, bridge.addAttachment("rh-1", "n", "aGk=", null).reason);
        verify(report, never()).setSummary("late");
        assertEquals(Outcome.Reason.STALE, bridge.read("rh-99").reason);
    }

    @Test
    public void withoutAPipelineAHandlerHandleIsStale() {
        final CreatedReportBridge bridge = new CreatedReportBridge(new CreatedReports(), mock(BridgeOps.SdkPort.class), scheduler);
        assertEquals(Outcome.Reason.STALE, bridge.read("rh-1").reason);
        assertEquals(Outcome.Reason.STALE, bridge.update("rh-1", "{\"summary\":\"x\"}").reason);
        assertEquals(Outcome.Reason.STALE, bridge.addAttachment("rh-1", "n", "aGk=", null).reason);
    }

    @Test
    public void theHubEmitsOnlyWhenAnEmitterListens() {
        final EmitterHub hub = new EmitterHub();
        assertFalse(hub.reportHandler("rh-1", "before", "r", "bug", 5L)); // no emitter
        final FakeEmitter emitter = new FakeEmitter();
        hub.setEmitter(emitter);
        emitter.listening = false;
        assertFalse(hub.reportHandler("rh-1", "before", "r", "bug", 5L));
        emitter.listening = true;
        assertTrue(hub.reportHandler("rh-1", "before", "r", "bug", 5L));
        assertEquals("rh-1|before|r|bug|5", String.join("|", emitter.handlerEvents.get(0)));
        emitter.throwOnRequest = true;
        assertFalse(hub.reportHandler("rh-2", "before", "r", "bug", 5L));
    }

    @Test
    public void everyPageStartEndsTheDeliveriesInFlight() {
        final FakeEmitter emitter = new FakeEmitter();
        final FakeSdk sdk = new FakeSdk();
        final WrapperRuntime runtime = runtimeWith(emitter, sdk);
        final BridgeOps ops = new BridgeOps(runtime, null, mock(BridgeOps.SdkPort.class));
        final BridgeGlue glue = new BridgeGlue(runtime, ops, new BridgeGlue.Host() {
            @Override
            public void notifyListeners(final String event, final java.util.Map<String, Object> payload) {
            }

            @Override
            public boolean hasListeners(final String event) {
                return false;
            }
        });
        runtime.reportHandlers.setPhases(true, true);
        final Report report = report("r1", IssueType.Bug);
        final AtomicInteger done = new AtomicInteger();
        runtime.reportHandlers.dispatch(false, report, false, done::incrementAndGet, LIVE);
        assertEquals(0, done.get());
        glue.onRendererGone();
        assertEquals(1, done.get());
        assertStripped(report);
    }

    @Test
    public void theGlueEmitsTheEventFieldsAndReadsTheCallFields() {
        final FakeSdk sdk = new FakeSdk();
        final WrapperRuntime runtime = TestSupport.runtime(new FakeEnv(), sdk);
        final BridgeOps ops = new BridgeOps(runtime, null, mock(BridgeOps.SdkPort.class));
        final List<String> events = new ArrayList<>();
        final List<java.util.Map<String, Object>> payloads = new ArrayList<>();
        final BridgeGlue glue = new BridgeGlue(runtime, ops, new BridgeGlue.Host() {
            @Override
            public void notifyListeners(final String event, final java.util.Map<String, Object> payload) {
                events.add(event);
                payloads.add(payload);
            }

            @Override
            public boolean hasListeners(final String event) {
                return true;
            }
        });
        glue.emitReportHandler("rh-1", "before", "r1", "bug", 20_000L);
        assertEquals(Collections.singletonList("reportHandler"), events);
        assertEquals(new java.util.ArrayList<>(java.util.Arrays.asList("handle", "phase", "reportId", "type", "deadlineMs")), new ArrayList<>(payloads.get(0).keySet()));
        assertEquals(20_000L, payloads.get(0).get("deadlineMs"));
    }
}
