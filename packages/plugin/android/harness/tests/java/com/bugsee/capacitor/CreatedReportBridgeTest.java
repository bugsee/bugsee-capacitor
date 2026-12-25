package com.bugsee.capacitor;

import com.bugsee.capacitor.TestSupport.FakeEnv;
import com.bugsee.capacitor.TestSupport.FakeSdk;
import com.bugsee.library.contracts.common.Callback1;
import com.bugsee.library.contracts.options.IssueSeverity;
import com.bugsee.library.contracts.reporting.Attachment;
import com.bugsee.library.contracts.reporting.Report;
import com.bugsee.library.contracts.reporting.ReportCreationListener;

import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.Serializable;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executor;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.fail;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Created reports (A37) on the Android side: the handle registry, validation, the bounded file copy, deadlines, release. No SDK is launched. */
public class CreatedReportBridgeTest {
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
                final int at = tasks.indexOf(task);
                if (at >= 0) {
                    cancels++;
                    tasks.remove(at);
                    delays.remove(at);
                }
            };
        }

        /** Runs (and removes) every pending task scheduled with exactly this delay. */
        void fire(final long delayMs) {
            for (int i = 0; i < tasks.size(); i++) {
                if (delays.get(i) == delayMs) {
                    final Runnable task = tasks.remove(i);
                    delays.remove(i);
                    i--;
                    task.run();
                }
            }
        }

        boolean has(final long delayMs) {
            return delays.contains(delayMs);
        }
    }

    private WrapperRuntime runtime;
    private BridgeOps.SdkPort sdk;
    private ManualScheduler scheduler;
    private BridgeOps ops;
    private CreatedReportBridge reports;
    private File dir;
    private long now;

    /** What the fake SDK does when asked for a report. */
    private ReportCreationListener listener;
    private boolean answerCreate = true;
    private Report nextReport;
    private final List<Report> made = new ArrayList<>();
    private final List<Callback1<Boolean>> uploads = new ArrayList<>();
    private boolean autoUpload = true;
    private boolean uploadResult = true;
    private final List<Report> uploaded = new ArrayList<>();
    private final List<String> dataAttachmentNames = new ArrayList<>();
    private final List<byte[]> dataAttachments = new ArrayList<>();
    private boolean refuseAttachment;
    private final java.util.Map<java.io.FileDescriptor, File> opened = new java.util.IdentityHashMap<>();
    private int closedDescriptors;
    private int openedDescriptors;
    /** The platform's descriptors on the JVM: backed by real files, counting what is opened and closed. */
    private final CreatedReportBridge.FileAccess files = new CreatedReportBridge.FileAccess() {
        @Override
        public java.io.FileDescriptor open(final String path) throws OpenError {
            final File f = new File(path);
            if (!f.exists()) {
                throw new OpenError(2);
            }
            final java.io.FileDescriptor d = new java.io.FileDescriptor();
            opened.put(d, f);
            openedDescriptors++;
            return d;
        }

        @Override
        public boolean isRegular(final java.io.FileDescriptor descriptor) {
            return opened.get(descriptor).isFile();
        }

        @Override
        public java.io.InputStream stream(final java.io.FileDescriptor descriptor) {
            try {
                return new java.io.FileInputStream(opened.get(descriptor));
            } catch (final java.io.FileNotFoundException e) {
                throw new IllegalStateException();
            }
        }

        @Override
        public void close(final java.io.FileDescriptor descriptor) {
            closedDescriptors++;
        }
    };

    private Report newReport() {
        final Report r = mock(Report.class);
        final List<Attachment> held = new ArrayList<>();
        when(r.getAttachments()).thenReturn(held);
        when(r.isVideoIncluded()).thenReturn(true);
        when(r.getLabels()).thenReturn(new ArrayList<>());
        when(r.getAttributes()).thenReturn(new LinkedHashMap<String, Serializable>());
        final Attachment named = mock(Attachment.class);
        when(named.getName()).thenReturn("n");
        when(r.addAttachment(any(byte[].class), anyString(), any())).thenAnswer(inv -> {
            if (refuseAttachment) {
                return null;
            }
            dataAttachmentNames.add(inv.getArgument(1));
            dataAttachments.add(inv.getArgument(0));
            final Attachment a = mock(Attachment.class);
            when(a.getName()).thenReturn(inv.<String>getArgument(1));
            held.add(a);
            return a;
        });
        made.add(r);
        return r;
    }

    @Before
    public void setUp() throws IOException {
        runtime = TestSupport.runtime(new FakeEnv(), new FakeSdk());
        runtime.createdReports.clock = () -> now;
        scheduler = new ManualScheduler();
        dir = Files.createTempDirectory("bugsee-reports").toFile();
        sdk = mock(BridgeOps.SdkPort.class);
        doAnswer(inv -> {
            listener = inv.getArgument(0);
            if (answerCreate) {
                listener.onCreated(nextReport != null ? nextReport : newReport());
                nextReport = null;
            }
            return null;
        }).when(sdk).createReport(any());
        doAnswer(inv -> {
            uploaded.add(inv.getArgument(0));
            final Callback1<Boolean> done = inv.getArgument(1);
            if (autoUpload) {
                done.run(uploadResult);
            } else {
                uploads.add(done);
            }
            return null;
        }).when(sdk).uploadReport(any(), any());
        final Executor main = Runnable::run;
        ops = new BridgeOps(runtime, new ChannelBridge(runtime.registry, () -> null), sdk, scheduler, main);
        reports = ops.reports();
        reports.files = files;
        reports.discarder = task -> scheduler.schedule(task, 0L); // discards run when a test fires them
    }

    @After
    public void tearDown() {
        final File[] left = dir.listFiles();
        if (left != null) {
            for (final File f : left) {
                f.delete();
            }
        }
        dir.delete();
    }

    private Outcome create(final Object ttl) {
        final List<Outcome> out = new ArrayList<>();
        reports.create(ttl, out::add);
        assertEquals("createReport answers exactly once", 1, out.size());
        return out.get(0);
    }

    private String handle() {
        final Outcome o = create(600000L);
        assertTrue(o.isOk());
        return (String) o.result.get("handle");
    }

    private Outcome upload(final Object handle) {
        final List<Outcome> out = new ArrayList<>();
        reports.upload(handle, out::add);
        assertEquals(1, out.size());
        return out.get(0);
    }

    private static void assertReason(final Outcome.Reason reason, final Outcome o) {
        assertEquals(reason, o.reason);
    }

    // ---- createReport ---------------------------------------------------------------------------------

    @Test
    public void createReturnsAHandleAndHoldsTheReportForItsTimeToLive() {
        final Outcome o = create(600000L);
        assertTrue(o.isOk());
        assertEquals("cr-1", o.result.get("handle"));
        assertTrue("the time to live is scheduled", scheduler.has(600000L));
        assertFalse("the create deadline was cancelled once the SDK answered", scheduler.has(CreatedReportBridge.CREATE_TIMEOUT_MS));
    }

    @Test
    public void createAcceptsBothEndsOfTheTimeToLiveRangeAndAnIntegralDouble() {
        assertTrue(create(1000L).isOk());
        reports.discard("cr-1");
        assertTrue(create(3_600_000).isOk());
        reports.discard("cr-2");
        assertTrue(create(5000.0).isOk());
    }

    @Test
    public void createRejectsABadTimeToLiveInvalidAndNeverAsksTheSdk() {
        for (final Object bad : new Object[] {null, JSONObject.NULL, "600000", true, 999L, 3_600_001L, 1500.5, Double.NaN, Double.POSITIVE_INFINITY, 0, -1}) {
            assertReason(Outcome.Reason.INVALID, create(bad));
        }
        verify(sdk, never()).createReport(any());
    }

    @Test
    public void onlyOneReportIsOutstandingAtATime() {
        handle();
        assertReason(Outcome.Reason.UNAVAILABLE, create(600000L));
        verify(sdk, times(1)).createReport(any());
    }

    @Test
    public void aReportBeingCreatedAlsoCountsAsOutstanding() {
        answerCreate = false;
        final List<Outcome> first = new ArrayList<>();
        reports.create(600000L, first::add);
        assertTrue(first.isEmpty());
        assertReason(Outcome.Reason.UNAVAILABLE, create(600000L));
        listener.onCreated(newReport());
        assertEquals("cr-1", first.get(0).result.get("handle"));
    }

    @Test
    public void createFailsWhenTheSdkDoesNotAnswerAndItsLateReportIsDiscarded() {
        answerCreate = false;
        final List<Outcome> out = new ArrayList<>();
        reports.create(600000L, out::add);
        scheduler.fire(CreatedReportBridge.CREATE_TIMEOUT_MS);
        assertEquals(1, out.size());
        assertReason(Outcome.Reason.FAILED, out.get(0));
        final Report late = newReport();
        listener.onCreated(late);
        assertEquals("answered once", 1, out.size());
        scheduler.fire(0L);
        verify(late).clearAttachments();
        answerCreate = true;
        assertEquals("the slot is free again", "cr-1", create(600000L).result.get("handle"));
    }

    @Test
    public void aLateReportFromAnOldReservationNeverTakesTheSlotOfANewOne() {
        answerCreate = false;
        reports.create(600000L, o -> { });
        final ReportCreationListener first = listener;
        scheduler.fire(CreatedReportBridge.CREATE_TIMEOUT_MS);
        final List<Outcome> second = new ArrayList<>();
        reports.create(600000L, second::add);
        final Report stale = newReport();
        first.onCreated(stale);
        assertTrue("the new reservation is still waiting", second.isEmpty());
        scheduler.fire(0L);
        verify(stale).clearAttachments();
        final Report fresh = newReport();
        listener.onCreated(fresh);
        assertEquals("cr-1", second.get(0).result.get("handle"));
        assertNotNull(reports.read("cr-1").result);
    }

    @Test
    public void createFailsWhenTheSdkAnswersNoReport() {
        nextReport = null;
        answerCreate = false;
        final List<Outcome> out = new ArrayList<>();
        reports.create(600000L, out::add);
        listener.onCreated(null);
        assertReason(Outcome.Reason.FAILED, out.get(0));
        answerCreate = true;
        assertTrue("the slot is free", create(600000L).isOk());
    }

    @Test
    public void createFailsCodeOnlyWhenTheSdkThrows() {
        doAnswer(inv -> {
            throw new IllegalStateException("secret native text");
        }).when(sdk).createReport(any());
        final Outcome o = create(600000L);
        assertReason(Outcome.Reason.FAILED, o);
        assertEquals("bugsee.createReport.failed", Outcome.code("createReport", o.reason));
        doAnswer(inv -> {
            inv.<ReportCreationListener>getArgument(0).onCreated(newReport());
            return null;
        }).when(sdk).createReport(any());
        assertTrue("the slot is free", create(600000L).isOk());
    }

    @Test
    public void startingMoreThanSixReportsInAMinuteIsRefusedUntilTheWindowPasses() {
        for (int i = 1; i <= CreatedReports.RATE_LIMIT; i++) {
            final String h = handle();
            assertEquals("cr-" + i, h);
            assertTrue(reports.discard(h).isOk());
        }
        assertReason(Outcome.Reason.UNAVAILABLE, create(600000L));
        now += CreatedReports.RATE_WINDOW_MS - 1;
        assertReason(Outcome.Reason.UNAVAILABLE, create(600000L));
        now += 1;
        assertEquals("cr-7", handle());
    }

    @Test
    public void handlesAreNeverReused() {
        final String a = handle();
        reports.discard(a);
        final String b = handle();
        assertEquals("cr-1", a);
        assertEquals("cr-2", b);
        assertReason(Outcome.Reason.STALE, reports.read(a));
    }

    @Test
    public void aStopWhileTheSdkNeverAnswersRejectsTheCreateAtOnce() {
        answerCreate = false;
        final List<Outcome> out = new ArrayList<>();
        reports.create(600000L, out::add);
        assertTrue(out.isEmpty());
        ops.stop(o -> { });
        assertEquals(1, out.size());
        assertReason(Outcome.Reason.FAILED, out.get(0));
        scheduler.fire(CreatedReportBridge.CREATE_TIMEOUT_MS);
        assertEquals("answered once", 1, out.size());
    }

    // ---- time to live, release --------------------------------------------------------------------------

    @Test
    public void aReportExpiresAtItsTimeToLiveAndItsAttachmentsAreCleared() {
        final String h = handle();
        final Report held = made.get(0);
        scheduler.fire(600000L);
        assertReason(Outcome.Reason.STALE, reports.read(h));
        assertReason(Outcome.Reason.STALE, reports.update(h, "{\"summary\":\"x\"}"));
        assertReason(Outcome.Reason.STALE, reports.addAttachment(h, "n", "aGk=", null));
        assertReason(Outcome.Reason.STALE, upload(h));
        assertReason(Outcome.Reason.STALE, reports.discard(h));
        verify(held, never()).clearAttachments();
        scheduler.fire(0L);
        verify(held).clearAttachments();
        assertTrue("a new report can be made", create(600000L).isOk());
    }

    @Test
    public void stoppingTheSdkReleasesTheReportWhetherOrNotTheStopSucceeds() {
        for (final boolean stopThrows : new boolean[] {false, true}) {
            doAnswer(inv -> {
                if (stopThrows) {
                    throw new IllegalStateException("secret native text");
                }
                inv.<Runnable>getArgument(0).run();
                return null;
            }).when(sdk).stop(any());
            final String h = handle();
            final Report held = made.get(made.size() - 1);
            final List<Outcome> stopped = new ArrayList<>();
            ops.stop(stopped::add);
            assertEquals(1, stopped.size());
            assertEquals(stopThrows ? Outcome.Reason.FAILED : null, stopped.get(0).reason);
            assertReason(Outcome.Reason.STALE, reports.read(h));
            scheduler.fire(0L);
            verify(held).clearAttachments();
        }
    }

    @Test
    public void aReportCreatedWhileTheStopIsRunningIsReleasedWhenTheStopAnswers() {
        final List<Runnable> stopDone = new ArrayList<>();
        doAnswer(inv -> {
            stopDone.add(inv.getArgument(0));
            return null;
        }).when(sdk).stop(any());
        final List<Outcome> stopped = new ArrayList<>();
        ops.stop(stopped::add);
        final String h = handle(); // JS keeps sending calls until the stop answers
        assertTrue(reports.read(h).isOk());
        stopDone.get(0).run();
        assertEquals(1, stopped.size());
        assertReason(Outcome.Reason.STALE, reports.read(h));
        scheduler.fire(0L);
        verify(made.get(0)).clearAttachments();
        assertTrue("the slot is free", create(600000L).isOk());
    }

    @Test
    public void aStopWhileTheSdkIsStillCreatingRefusesItsLateReport() {
        answerCreate = false;
        final List<Outcome> out = new ArrayList<>();
        reports.create(600000L, out::add);
        ops.stop(o -> { });
        final Report late = newReport();
        listener.onCreated(late);
        assertReason(Outcome.Reason.FAILED, out.get(0));
        scheduler.fire(0L);
        verify(late).clearAttachments();
        assertReason(Outcome.Reason.STALE, reports.read("cr-1"));
    }

    @Test
    public void aCommitModeStartKeepsTheReportAndTheCommitReleasesIt() {
        final BridgeGlue glue = new BridgeGlue(runtime, ops, mock(BridgeGlue.Host.class));
        glue.onLoad();
        glue.setCommitHook(true);
        final String h = handle();
        glue.commitClientStarting(true);
        glue.onPageStarted(); // the old document is still shown
        glue.commitClientStarting(false);
        assertTrue("a navigation start alone changes nothing", reports.read(h).isOk());
        glue.onPageLoaded(); // the navigation never committed (a download, say)
        assertTrue("a navigation that never commits keeps the report", reports.read(h).isOk());
        glue.commitClientStarting(true);
        glue.onPageStarted();
        glue.commitClientStarting(false);
        glue.onDocumentCommitted();
        assertReason(Outcome.Reason.STALE, reports.read(h));
        scheduler.fire(0L);
        verify(made.get(0)).clearAttachments();
    }

    @Test
    public void aFileIsReadOnlyUpToTheBoundEvenWhenItNeverEnds() throws Exception {
        final String h = handle();
        final CreatedReportBridge.FileAccess inner = files;
        final long[] handedOut = {0};
        reports.files = new CreatedReportBridge.FileAccess() {
            @Override
            public java.io.FileDescriptor open(final String path) throws OpenError {
                return inner.open(path);
            }

            @Override
            public boolean isRegular(final java.io.FileDescriptor descriptor) throws OpenError {
                return inner.isRegular(descriptor);
            }

            @Override
            public java.io.InputStream stream(final java.io.FileDescriptor descriptor) {
                return new java.io.InputStream() {
                    @Override
                    public int read() {
                        handedOut[0]++;
                        return 7;
                    }

                    @Override
                    public int read(final byte[] buffer, final int offset, final int length) {
                        handedOut[0] += length;
                        java.util.Arrays.fill(buffer, offset, offset + length, (byte) 7);
                        return length;
                    }
                };
            }

            @Override
            public void close(final java.io.FileDescriptor descriptor) {
                inner.close(descriptor);
            }
        };
        assertReason(Outcome.Reason.INVALID, reports.addAttachment(h, "n", null, source(10).getAbsolutePath()));
        assertEquals("the read stops at 3 MB + 1 byte", 3L * 1024L * 1024L + 1L, handedOut[0]);
    }

    @Test
    public void aNavigationStartInFallbackModeReleasesTheReport() {
        final BridgeGlue glue = new BridgeGlue(runtime, ops, mock(BridgeGlue.Host.class));
        glue.onLoad();
        final String h = handle();
        glue.onPageStarted(); // no commit hook: the start itself is a new page generation
        assertReason(Outcome.Reason.STALE, reports.read(h));
        scheduler.fire(0L);
        verify(made.get(0)).clearAttachments();
    }

    @Test
    public void aRendererLossReleasesTheReport() {
        final BridgeGlue glue = new BridgeGlue(runtime, ops, mock(BridgeGlue.Host.class));
        glue.onLoad();
        final String h = handle();
        glue.onRendererGone(); // a new page generation
        assertReason(Outcome.Reason.STALE, reports.read(h));
        scheduler.fire(0L);
        verify(made.get(0)).clearAttachments();
    }

    private static final class RecordingCall implements BridgeGlue.Call {
        final java.util.Map<String, Object> data = new java.util.HashMap<>();
        final java.util.Map<String, Object> resolved = new java.util.HashMap<>();
        final List<String> rejected = new ArrayList<>();

        @Override
        public Object opt(final String key) {
            return data.get(key);
        }

        @Override
        public void resolve() { }

        @Override
        public void resolveWith(final java.util.Map<String, Object> result) {
            resolved.putAll(result);
        }

        @Override
        public void rejectCode(final String code) {
            rejected.add(code);
        }
    }

    @Test
    public void aDestroyedPluginEndsItsCreateThatIsStillWaitingForTheSdk() {
        answerCreate = false;
        final BridgeGlue first = new BridgeGlue(runtime, ops, mock(BridgeGlue.Host.class));
        first.onLoad();
        final RecordingCall call = new RecordingCall();
        call.data.put("timeToLiveMs", 600000L);
        first.createReport(call);
        assertTrue(call.rejected.isEmpty() && call.resolved.isEmpty());
        assertReason(Outcome.Reason.UNAVAILABLE, create(600000L)); // the slot is held while it waits
        first.onDestroy();
        assertEquals("answered at once, not left to the create deadline", java.util.Collections.singletonList("bugsee.createReport.failed"), call.rejected);
        assertFalse("its deadline is cancelled", scheduler.has(CreatedReportBridge.CREATE_TIMEOUT_MS));
        final Report late = newReport();
        listener.onCreated(late); // the SDK answers afterwards: refused, and discarded
        scheduler.fire(0L);
        verify(late).clearAttachments();
        assertEquals("answered once", 1, call.rejected.size());
        assertTrue(call.resolved.isEmpty());
        answerCreate = true;
        assertEquals("the slot is free at once", "cr-1", create(600000L).result.get("handle"));
    }

    @Test
    public void aRefusedSecondCreateDoesNotMakeThePluginForgetItsCreateThatIsStillWaiting() {
        answerCreate = false;
        final BridgeGlue first = new BridgeGlue(runtime, ops, mock(BridgeGlue.Host.class));
        first.onLoad();
        final RecordingCall waiting = new RecordingCall();
        waiting.data.put("timeToLiveMs", 600000L);
        first.createReport(waiting);
        final RecordingCall refused = new RecordingCall(); // busy: the slot is taken by the first
        refused.data.put("timeToLiveMs", 600000L);
        first.createReport(refused);
        assertEquals(java.util.Collections.singletonList("bugsee.createReport.unavailable"), refused.rejected);
        final RecordingCall invalid = new RecordingCall();
        invalid.data.put("timeToLiveMs", 5L);
        first.createReport(invalid);
        assertEquals(java.util.Collections.singletonList("bugsee.createReport.invalid"), invalid.rejected);
        first.onDestroy();
        assertEquals(java.util.Collections.singletonList("bugsee.createReport.failed"), waiting.rejected);
        assertFalse(scheduler.has(CreatedReportBridge.CREATE_TIMEOUT_MS));
    }

    @Test
    public void aDestroyedPluginLeavesAnotherInstancesCreateWaiting() {
        answerCreate = false;
        final BridgeGlue first = new BridgeGlue(runtime, ops, mock(BridgeGlue.Host.class));
        final BridgeGlue second = new BridgeGlue(runtime, ops, mock(BridgeGlue.Host.class));
        first.onLoad();
        second.onLoad();
        final RecordingCall call = new RecordingCall();
        call.data.put("timeToLiveMs", 600000L);
        second.createReport(call);
        first.onDestroy(); // it asked for nothing: the reservation is not its own
        assertTrue(call.rejected.isEmpty());
        listener.onCreated(newReport());
        assertEquals("cr-1", call.resolved.get("handle"));
    }

    @Test
    public void aCreateAnsweredAfterItsPluginWasDestroyedIsReleasedAtOnce() {
        answerCreate = false;
        final BridgeGlue first = new BridgeGlue(runtime, ops, mock(BridgeGlue.Host.class));
        first.onLoad();
        final RecordingCall call = new RecordingCall();
        call.data.put("timeToLiveMs", 600000L);
        first.createReport(call);
        // The SDK's answer is on its way when the destruction starts: the answer registers the report, then the destruction runs.
        listener.onCreated(newReport());
        assertEquals("cr-1", call.resolved.get("handle"));
        first.onDestroy();
        assertReason(Outcome.Reason.STALE, reports.read("cr-1"));
        // A call the destroyed instance still receives is refused without asking the SDK for a report.
        final RecordingCall zombie = new RecordingCall();
        zombie.data.put("timeToLiveMs", 600000L);
        first.createReport(zombie);
        assertEquals(java.util.Collections.singletonList("bugsee.createReport.failed"), zombie.rejected);
        verify(sdk, times(1)).createReport(any());
        answerCreate = true;
        assertEquals("no slot is held", "cr-2", create(600000L).result.get("handle"));
    }

    @Test
    public void aCreateReservedWhileItsPluginIsBeingDestroyedIsReleasedByTheCaller() {
        // The destruction runs after the reservation but before the glue has stored its stamp: the glue releases it once create returns.
        answerCreate = false;
        final BridgeGlue first = new BridgeGlue(runtime, ops, mock(BridgeGlue.Host.class));
        first.onLoad();
        doAnswer(inv -> {
            listener = inv.getArgument(0);
            first.onDestroy(); // on another thread in life: here, between the reservation and the return of create
            return null;
        }).when(sdk).createReport(any());
        final RecordingCall call = new RecordingCall();
        call.data.put("timeToLiveMs", 600000L);
        first.createReport(call);
        assertEquals(java.util.Collections.singletonList("bugsee.createReport.failed"), call.rejected);
        final Report late = newReport();
        listener.onCreated(late);
        scheduler.fire(0L);
        verify(late).clearAttachments();
    }

    @Test
    public void aDestroyedPluginReleasesItsOwnReportAndNotAnotherInstancesReport() {
        final BridgeGlue first = new BridgeGlue(runtime, ops, mock(BridgeGlue.Host.class));
        final BridgeGlue second = new BridgeGlue(runtime, ops, mock(BridgeGlue.Host.class));
        first.onLoad();
        second.onLoad();
        final RecordingCall call = new RecordingCall();
        call.data.put("timeToLiveMs", 600000L);
        first.createReport(call);
        final String h = (String) call.resolved.get("handle");
        second.onDestroy(); // an old activity destroyed after the new page made its report: this one is not its report
        assertTrue(reports.read(h).isOk());
        first.onDestroy(); // the activity, its WebView and the plugin are gone while the process lives on
        assertReason(Outcome.Reason.STALE, reports.read(h));
        scheduler.fire(0L);
        verify(made.get(0)).clearAttachments();
        first.onDestroy(); // a second destroy changes nothing
    }

    @Test
    public void aStaleHandleIsNotMistakenForAMalformedOne() {
        handle();
        for (final Object bad : new Object[] {null, "", 5, JSONObject.NULL}) {
            assertReason(Outcome.Reason.INVALID, reports.read(bad));
            assertReason(Outcome.Reason.INVALID, reports.update(bad, "{}"));
            assertReason(Outcome.Reason.INVALID, reports.addAttachment(bad, "n", "aGk=", null));
            assertReason(Outcome.Reason.INVALID, upload(bad));
            assertReason(Outcome.Reason.INVALID, reports.discard(bad));
        }
        assertReason(Outcome.Reason.STALE, reports.read("cr-99"));
        assertReason(Outcome.Reason.STALE, reports.read("nope"));
    }

    // ---- read, update ---------------------------------------------------------------------------------

    @Test
    public void readAnswersTheSnapshotAsJsonText() throws Exception {
        final String h = handle();
        final Report r = made.get(0);
        when(r.getSummary()).thenReturn("sum \"q\"");
        when(r.getDescription()).thenReturn(null);
        when(r.getSeverity()).thenReturn(IssueSeverity.Critical);
        when(r.getLabels()).thenReturn(new ArrayList<>(java.util.Arrays.asList("a", "b")));
        final Map<String, Serializable> attributes = new LinkedHashMap<>();
        attributes.put("s", "x");
        attributes.put("n", 3);
        attributes.put("d", 1.5);
        attributes.put("b", true);
        attributes.put("o", new ArrayList<String>());
        when(r.getAttributes()).thenReturn(attributes);
        when(r.isVideoIncluded()).thenReturn(false);
        r.addAttachment(new byte[1], "f.txt", null);
        final Outcome o = reports.read(h);
        assertTrue(o.isOk());
        final JSONObject json = new JSONObject((String) o.result.get("json"));
        assertEquals("sum \"q\"", json.getString("summary"));
        assertTrue(json.isNull("description"));
        assertEquals(IssueSeverity.Critical.getValue(), json.getInt("severity"));
        assertEquals("[\"a\",\"b\"]", json.getJSONArray("labels").toString());
        assertEquals("[\"f.txt\"]", json.getJSONArray("attachmentNames").toString());
        final JSONObject attrs = json.getJSONObject("attributes");
        assertEquals("x", attrs.getString("s"));
        assertEquals(3, attrs.getInt("n"));
        assertEquals(1.5, attrs.getDouble("d"), 0);
        assertTrue(attrs.getBoolean("b"));
        assertFalse("a non-scalar attribute is left out", attrs.has("o"));
        assertFalse(json.getBoolean("videoIncluded"));
    }

    @Test
    public void readFailsCodeOnlyWhenTheSdkThrows() {
        final String h = handle();
        when(made.get(0).getSummary()).thenThrow(new IllegalStateException("secret native text"));
        final Outcome o = reports.read(h);
        assertReason(Outcome.Reason.FAILED, o);
        assertNull(o.result);
    }

    @Test
    public void updateAppliesEveryFieldOfOnePatch() {
        final String h = handle();
        final Report r = made.get(0);
        final String patch = "{\"summary\":\"s\",\"description\":null,\"severity\":4,\"labels\":[\"x\",\"y\"],\"videoIncluded\":false,"
                + "\"clearAttributes\":true,\"attributeName\":\"plan\",\"attributeJson\":\"\\\"pro\\\"\",\"removeAttribute\":\"old\"}";
        assertTrue(reports.update(h, patch).isOk());
        verify(r).setSummary("s");
        verify(r).setDescription(null);
        verify(r).setSeverity(IssueSeverity.fromIntValue(4));
        verify(r).setLabels(java.util.Arrays.asList("x", "y"));
        verify(r).setVideoIncluded(false);
        verify(r).clearAllAttributes();
        verify(r).setAttribute("plan", "pro");
        verify(r).removeAttribute("old");
    }

    @Test
    public void updatePassesAttributeNumbersAsIntegerOrDouble() {
        final String h = handle();
        final Report r = made.get(0);
        reports.update(h, "{\"attributeName\":\"i\",\"attributeJson\":\"7\"}");
        reports.update(h, "{\"attributeName\":\"d\",\"attributeJson\":\"7.5\"}");
        reports.update(h, "{\"attributeName\":\"b\",\"attributeJson\":\"true\"}");
        verify(r).setAttribute("i", 7L);
        verify(r).setAttribute("d", 7.5);
        verify(r).setAttribute("b", true);
    }

    @Test
    public void updateRejectsAnyBadFieldInvalidAndChangesNothing() {
        final String h = handle();
        final Report r = made.get(0);
        final String[] bad = {
            "not json", "[]", "null", "{\"unknown\":1}", "{\"summary\":5}", "{\"description\":true}", "{\"severity\":0}", "{\"severity\":6}",
            "{\"severity\":2.5}", "{\"severity\":\"3\"}", "{\"labels\":\"a\"}", "{\"labels\":[1]}", "{\"labels\":[null]}", "{\"videoIncluded\":\"no\"}",
            "{\"attributeName\":\"a\"}", "{\"attributeJson\":\"1\"}", "{\"attributeName\":\"\",\"attributeJson\":\"1\"}",
            "{\"attributeName\":\"a\",\"attributeJson\":\"{}\"}", "{\"attributeName\":\"a\",\"attributeJson\":\"null\"}",
            "{\"removeAttribute\":\"\"}", "{\"removeAttribute\":3}", "{\"clearAttributes\":false}", "{\"clearAttributes\":1}",
            // one good field next to a bad one: nothing is applied
            "{\"summary\":\"ok\",\"severity\":9}",
        };
        for (final String patch : bad) {
            assertReason(Outcome.Reason.INVALID, reports.update(h, patch));
        }
        assertReason(Outcome.Reason.INVALID, reports.update(h, null));
        assertReason(Outcome.Reason.INVALID, reports.update(h, 5));
        verify(r, never()).setSummary(any());
        verify(r, never()).setSeverity(any());
        verify(r, never()).setLabels(any());
    }

    @Test
    public void removeAttributeAloneRemovesOnlyThatAttribute() {
        final String h = handle();
        final Report r = made.get(0);
        assertTrue(reports.update(h, "{\"removeAttribute\":\"old\"}").isOk());
        verify(r).removeAttribute("old");
        verify(r, never()).clearAllAttributes();
    }

    @Test
    public void anEmptyPatchIsAccepted() {
        assertTrue(reports.update(handle(), "{}").isOk());
    }

    @Test
    public void updateFailsCodeOnlyWhenTheSdkThrows() {
        final String h = handle();
        org.mockito.Mockito.doThrow(new IllegalStateException("secret native text")).when(made.get(0)).setSummary(any());
        assertReason(Outcome.Reason.FAILED, reports.update(h, "{\"summary\":\"x\"}"));
    }

    // ---- attachments: data ----------------------------------------------------------------------------

    private static String b64(final byte[] bytes) {
        return java.util.Base64.getEncoder().encodeToString(bytes);
    }

    @Test
    public void aDataAttachmentIsDecodedAndAddedWithItsName() {
        final String h = handle();
        assertTrue(reports.addAttachment(h, "hello.txt", b64("hello".getBytes(StandardCharsets.UTF_8)), null).isOk());
        assertEquals(Collections.singletonList("hello.txt"), dataAttachmentNames);
        assertArrayEquals("hello".getBytes(StandardCharsets.UTF_8), dataAttachments.get(0));
        assertTrue(reports.addAttachment(h, "empty", "", JSONObject.NULL).isOk());
        assertEquals(0, dataAttachments.get(1).length);
    }

    @Test
    public void everyPaddingShapeDecodesLikeTheReferenceDecoder() {
        final String h = handle();
        for (int length = 0; length <= 9; length++) {
            final byte[] bytes = new byte[length];
            for (int i = 0; i < length; i++) {
                bytes[i] = (byte) (i * 37 + 11);
            }
            assertArrayEquals(bytes, CreatedReportBridge.decodeBase64(b64(bytes)));
        }
        assertNotNull(h);
    }

    @Test
    public void aDataAttachmentOfExactlyThreeMegabytesIsAcceptedAndOneByteMoreIsNot() {
        final String h = handle();
        assertTrue(reports.addAttachment(h, "big", b64(new byte[3 * 1024 * 1024]), null).isOk());
        assertReason(Outcome.Reason.INVALID, reports.addAttachment(h, "bigger", b64(new byte[3 * 1024 * 1024 + 1]), null));
        assertEquals(1, dataAttachments.size());
    }

    @Test
    public void attachmentArgumentsAreValidatedInvalidAndNothingIsAdded() {
        final String h = handle();
        final String ok = "aGk=";
        final Object[][] bad = {
            {null, ok, null}, {"", ok, null}, {5, ok, null}, {"a\nb", ok, null}, {"a\u007f", ok, null}, {repeat('x', 256), ok, null},
            {"n", null, null}, {"n", JSONObject.NULL, JSONObject.NULL}, {"n", ok, "/tmp/x"}, {"n", 5, null}, {"n", null, 5},
            {"n", "abc", null}, {"n", "ab=c", null}, {"n", "====", null}, {"n", "a===", null}, {"n", "aGk", null}, {"n", " aGk=", null},
            {"n", "aGk=\n", null}, {"n", null, "relative/path"}, {"n", null, "file:///tmp/x"}, {"n", null, ""}, {"n", null, "/tmp/a\u0000b"},
        };
        for (final Object[] a : bad) {
            assertReason(Outcome.Reason.INVALID, reports.addAttachment(h, a[0], a[1], a[2]));
        }
        assertTrue(dataAttachments.isEmpty());
    }

    private static String repeat(final char c, final int n) {
        final char[] chars = new char[n];
        java.util.Arrays.fill(chars, c);
        return new String(chars);
    }

    @Test
    public void aNameOfExactly255UnitsIsAccepted() {
        assertTrue(reports.addAttachment(handle(), repeat('x', 255), "aGk=", null).isOk());
    }

    @Test
    public void aSixthAttachmentIsRefusedInvalid() {
        final String h = handle();
        for (int i = 0; i < 5; i++) {
            assertTrue(reports.addAttachment(h, "a" + i, "aGk=", null).isOk());
        }
        assertReason(Outcome.Reason.INVALID, reports.addAttachment(h, "a5", "aGk=", null));
        assertEquals(5, dataAttachments.size());
    }

    @Test
    public void anSdkRefusalOfAnAttachmentIsFailed() {
        final String h = handle();
        refuseAttachment = true;
        assertReason(Outcome.Reason.FAILED, reports.addAttachment(h, "n", "aGk=", null));
    }

    // ---- attachments: files (A14) ------------------------------------------------------------------------

    private File source(final int bytes) throws IOException {
        final File f = File.createTempFile("source", ".bin");
        f.deleteOnExit();
        try (FileOutputStream out = new FileOutputStream(f)) {
            final byte[] chunk = new byte[8192];
            java.util.Arrays.fill(chunk, (byte) 7);
            int left = bytes;
            while (left > 0) {
                final int n = Math.min(left, chunk.length);
                out.write(chunk, 0, n);
                left -= n;
            }
        }
        return f;
    }

    @Test
    public void aFileIsReadIntoMemoryAndAttachedUnderTheGivenName() throws Exception {
        final String h = handle();
        final File f = source(1000);
        assertTrue(reports.addAttachment(h, "log.txt", null, f.getAbsolutePath()).isOk());
        assertEquals(Collections.singletonList("log.txt"), dataAttachmentNames);
        assertArrayEquals(Files.readAllBytes(f.toPath()), dataAttachments.get(0));
        assertTrue("the source is left alone", f.isFile());
        assertTrue(f.delete());
        assertEquals("later changes to the file change nothing", 1000, dataAttachments.get(0).length);
    }

    @Test
    public void aFileOfExactlyThreeMegabytesIsAcceptedAndOneByteMoreIsInvalid() throws Exception {
        final String h = handle();
        assertTrue(reports.addAttachment(h, "ok", null, source(3 * 1024 * 1024).getAbsolutePath()).isOk());
        assertEquals(3 * 1024 * 1024, dataAttachments.get(0).length);
        assertReason(Outcome.Reason.INVALID, reports.addAttachment(h, "big", null, source(3 * 1024 * 1024 + 1).getAbsolutePath()));
        assertReason(Outcome.Reason.INVALID, reports.addAttachment(h, "huge", null, source(4 * 1024 * 1024).getAbsolutePath()));
        assertEquals("nothing over the limit reached the SDK", 1, dataAttachments.size());
    }

    @Test
    public void anEmptyFileIsAccepted() throws Exception {
        assertTrue(reports.addAttachment(handle(), "empty", null, source(0).getAbsolutePath()).isOk());
        assertEquals(0, dataAttachments.get(0).length);
    }

    @Test
    public void aMissingFileAndADirectoryAreInvalid() throws Exception {
        final String h = handle();
        assertReason(Outcome.Reason.INVALID, reports.addAttachment(h, "n", null, new File(dir, "missing").getAbsolutePath()));
        assertReason(Outcome.Reason.INVALID, reports.addAttachment(h, "n", null, dir.getAbsolutePath()));
        assertTrue(dataAttachments.isEmpty());
    }

    @Test
    public void everyOpenedDescriptorIsClosedOnEveryPath() throws Exception {
        final String h = handle();
        reports.addAttachment(h, "ok", null, source(10).getAbsolutePath());
        reports.addAttachment(h, "big", null, source(3 * 1024 * 1024 + 1).getAbsolutePath());
        reports.addAttachment(h, "dir", null, dir.getAbsolutePath());
        reports.addAttachment(h, "none", null, new File(dir, "missing").getAbsolutePath());
        assertEquals(3, openedDescriptors);
        assertEquals(openedDescriptors, closedDescriptors);
    }

    @Test
    public void openFailuresSplitTheSameWayAsOnIos() {
        for (final int errno : new int[] {1, 2, 6, 13, 20, 21, 36, 40}) {
            assertEquals(Outcome.Reason.INVALID, CreatedReportBridge.reasonForErrno(errno));
        }
        for (final int errno : new int[] {5, 12, 24, 0}) {
            assertEquals(Outcome.Reason.FAILED, CreatedReportBridge.reasonForErrno(errno));
        }
    }

    @Test
    public void aPipeInPlaceOfAFileIsInvalid() throws Exception {
        final File fifo = new File(dir, "pipe");
        org.junit.Assume.assumeTrue("no mkfifo on this machine", new ProcessBuilder("mkfifo", fifo.getAbsolutePath()).start().waitFor() == 0);
        assertReason(Outcome.Reason.INVALID, reports.addAttachment(handle(), "n", null, fifo.getAbsolutePath()));
    }

    @Test
    public void anSdkRefusalOfAFileIsFailed() throws Exception {
        final String h = handle();
        refuseAttachment = true;
        assertReason(Outcome.Reason.FAILED, reports.addAttachment(h, "n", null, source(10).getAbsolutePath()));
    }

    @Test
    public void aFileForAStaleHandleIsStaleAndTheFileIsNotRead() throws Exception {
        assertReason(Outcome.Reason.STALE, reports.addAttachment("cr-9", "n", null, new File(dir, "missing").getAbsolutePath()));
    }

    @Test
    public void aSixthFileIsRefused() throws Exception {
        final String h = handle();
        for (int i = 0; i < 5; i++) {
            assertTrue(reports.addAttachment(h, "a" + i, null, source(5).getAbsolutePath()).isOk());
        }
        assertReason(Outcome.Reason.INVALID, reports.addAttachment(h, "a5", null, source(5).getAbsolutePath()));
        assertEquals(5, dataAttachments.size());
    }

    // ---- upload, discard ------------------------------------------------------------------------------

    @Test
    public void uploadHandsTheReportToTheSdkOnceAndSpendsTheHandle() {
        final String h = handle();
        assertTrue(upload(h).isOk());
        assertEquals(Collections.singletonList(made.get(0)), uploaded);
        assertReason(Outcome.Reason.STALE, upload(h));
        assertReason(Outcome.Reason.STALE, reports.read(h));
        assertReason(Outcome.Reason.STALE, reports.update(h, "{}"));
        assertEquals("the slot is free", "cr-2", handle());
        assertEquals(1, uploaded.size());
    }

    @Test
    public void uploadIsFailedWhenTheSdkDeclinesAndTheHandleStaysSpent() {
        final String h = handle();
        uploadResult = false;
        assertReason(Outcome.Reason.FAILED, upload(h));
        assertReason(Outcome.Reason.STALE, upload(h));
        scheduler.fire(0L);
        verify(made.get(0)).clearAttachments();
    }

    @Test
    public void uploadIsFailedWhenTheSdkDoesNotAnswerInTimeAndALateAnswerIsIgnored() {
        final String h = handle();
        autoUpload = false;
        final List<Outcome> out = new ArrayList<>();
        reports.upload(h, out::add);
        assertTrue(out.isEmpty());
        assertTrue(scheduler.has(CreatedReportBridge.UPLOAD_TIMEOUT_MS));
        scheduler.fire(CreatedReportBridge.UPLOAD_TIMEOUT_MS);
        assertReason(Outcome.Reason.FAILED, out.get(0));
        uploads.get(0).run(true);
        assertEquals("answered once", 1, out.size());
    }

    @Test
    public void aDeclineAfterTheDeadlineStillClearsTheAttachments() {
        final String h = handle();
        autoUpload = false;
        reports.upload(h, o -> { });
        scheduler.fire(CreatedReportBridge.UPLOAD_TIMEOUT_MS);
        uploads.get(0).run(false);
        scheduler.fire(0L);
        verify(made.get(0)).clearAttachments();
    }

    @Test
    public void anAnswerInTimeCancelsTheDeadlineAndAnswersOnce() {
        final String h = handle();
        autoUpload = false;
        final List<Outcome> out = new ArrayList<>();
        reports.upload(h, out::add);
        uploads.get(0).run(true);
        uploads.get(0).run(false);
        assertEquals(1, out.size());
        assertTrue(out.get(0).isOk());
        assertFalse("the deadline was cancelled", scheduler.has(CreatedReportBridge.UPLOAD_TIMEOUT_MS));
    }

    @Test
    public void uploadFailsCodeOnlyWhenTheSdkThrows() {
        final String h = handle();
        doAnswer(inv -> {
            throw new IllegalStateException("secret native text");
        }).when(sdk).uploadReport(any(), any());
        final Outcome o = upload(h);
        assertReason(Outcome.Reason.FAILED, o);
        assertEquals("bugsee.uploadReport.failed", Outcome.code("uploadReport", o.reason));
        assertFalse("the deadline was cancelled", scheduler.has(CreatedReportBridge.UPLOAD_TIMEOUT_MS));
    }

    @Test
    public void discardReleasesTheReportOnceAndClearsItsAttachmentsOffTheCallingThread() {
        final String h = handle();
        assertTrue(reports.discard(h).isOk());
        verify(made.get(0), never()).clearAttachments();
        scheduler.fire(0L);
        verify(made.get(0)).clearAttachments();
        assertReason(Outcome.Reason.STALE, reports.discard(h));
        assertEquals("the slot is free", "cr-2", handle());
        assertEquals(0, uploaded.size());
    }

    @Test
    public void aFailingClearOfAttachmentsNeverEscapes() {
        final String h = handle();
        org.mockito.Mockito.doThrow(new IllegalStateException("secret native text")).when(made.get(0)).clearAttachments();
        assertTrue(reports.discard(h).isOk());
        scheduler.fire(0L);
    }

    // ---- the operation lock ---------------------------------------------------------------------------------

    /** Starts an addAttachment that stays inside the SDK until the returned latch is released. */
    private java.util.concurrent.CountDownLatch blockedAttachment(final String h, final Report report) throws Exception {
        final java.util.concurrent.CountDownLatch entered = new java.util.concurrent.CountDownLatch(1);
        final java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
        when(report.addAttachment(any(byte[].class), anyString(), any())).thenAnswer(inv -> {
            entered.countDown();
            release.await(10, java.util.concurrent.TimeUnit.SECONDS);
            return mock(Attachment.class);
        });
        final Thread adder = new Thread(() -> reports.addAttachment(h, "n", "aGk=", null));
        adder.start();
        assertTrue(entered.await(10, java.util.concurrent.TimeUnit.SECONDS));
        return release;
    }

    /** Waits (bounded) until the thread is parked on a lock, so the negative assertion that follows is made while it is contending. */
    private static void awaitContended(final Thread contender) throws Exception {
        final long end = System.nanoTime() + 10_000_000_000L;
        while (System.nanoTime() < end) {
            final Thread.State state = contender.getState();
            if (state == Thread.State.BLOCKED || state == Thread.State.WAITING || state == Thread.State.TIMED_WAITING) {
                return;
            }
            if (state == Thread.State.TERMINATED) {
                fail("the contender finished instead of waiting for the operation lock");
            }
            Thread.sleep(5);
        }
        fail("the contender never reached the operation lock");
    }

    @Test
    public void anUploadWaitsForAnAttachmentThatIsBeingAdded() throws Exception {
        final String h = handle();
        final java.util.concurrent.CountDownLatch release = blockedAttachment(h, made.get(0));
        final Thread uploader = new Thread(() -> reports.upload(h, o -> { }));
        uploader.start();
        awaitContended(uploader);
        assertTrue("the SDK has not been handed the report yet", uploaded.isEmpty());
        release.countDown();
        uploader.join(10_000);
        assertEquals(1, uploaded.size());
    }

    @Test
    public void aReleaseWaitsForAnAttachmentThatIsBeingAddedBeforeClearingIt() throws Exception {
        final String h = handle();
        reports.discarder = Runnable::run;
        final java.util.concurrent.CountDownLatch release = blockedAttachment(h, made.get(0));
        final Thread discarder = new Thread(() -> reports.release());
        discarder.start();
        awaitContended(discarder);
        verify(made.get(0), never()).clearAttachments();
        release.countDown();
        discarder.join(10_000);
        verify(made.get(0)).clearAttachments();
    }

    @Test
    public void aDiscardWaitsForAnAttachmentThatIsBeingAdded() throws Exception {
        final String h = handle();
        reports.discarder = Runnable::run;
        final java.util.concurrent.CountDownLatch release = blockedAttachment(h, made.get(0));
        final Thread discarder = new Thread(() -> reports.discard(h));
        discarder.start();
        awaitContended(discarder);
        verify(made.get(0), never()).clearAttachments();
        release.countDown();
        discarder.join(10_000);
        verify(made.get(0)).clearAttachments();
    }

    @Test
    public void aRecreatedPluginInstanceSharesTheOperationLock() throws Exception {
        final String h = handle();
        final CreatedReportBridge other = new CreatedReportBridge(runtime.createdReports, sdk, scheduler);
        final java.util.concurrent.CountDownLatch release = blockedAttachment(h, made.get(0));
        final java.util.concurrent.atomic.AtomicBoolean read = new java.util.concurrent.atomic.AtomicBoolean();
        final Thread reader = new Thread(() -> {
            other.read(h);
            read.set(true);
        });
        reader.start();
        awaitContended(reader);
        assertFalse("the second instance waits for the first one's operation", read.get());
        release.countDown();
        reader.join(10_000);
        assertTrue(read.get());
    }

    @Test
    public void aStopThatAnswersAfterItsDeadlineStillReleasesAReportCreatedInBetween() {
        final List<Runnable> stopDone = new ArrayList<>();
        doAnswer(inv -> {
            stopDone.add(inv.getArgument(0));
            return null;
        }).when(sdk).stop(any());
        final List<Outcome> stopped = new ArrayList<>();
        ops.stop(stopped::add);
        scheduler.fire(BridgeOps.STOP_DEADLINE_MS);
        assertReason(Outcome.Reason.FAILED, stopped.get(0));
        final String h = handle();
        stopDone.get(0).run();
        assertReason(Outcome.Reason.STALE, reports.read(h));
        assertEquals("answered once", 1, stopped.size());
    }

    @Test
    public void aLateAnswerOfAnEarlierStopNeverReleasesALaterRunsReport() {
        final List<Runnable> stopDone = new ArrayList<>();
        doAnswer(inv -> {
            stopDone.add(inv.getArgument(0));
            return null;
        }).when(sdk).stop(any());
        ops.stop(o -> { });
        scheduler.fire(BridgeOps.STOP_DEADLINE_MS); // the first stop timed out
        ops.stop(o -> { });
        stopDone.get(1).run(); // the retry succeeded: the old run is over
        final String h = handle(); // a new run
        stopDone.get(0).run(); // the first stop finally answers
        assertTrue("the new run's report is untouched", reports.read(h).isOk());
        scheduler.fire(0L);
        verify(made.get(0), never()).clearAttachments();
    }

    @Test
    public void aSecondAnswerWithTheHeldReportDoesNotClearItsAttachments() {
        answerCreate = false;
        reports.create(600000L, o -> { });
        final Report report = newReport();
        listener.onCreated(report);
        listener.onCreated(report); // the SDK answers twice with the same object
        assertTrue(reports.addAttachment("cr-1", "n", "aGk=", null).isOk());
        scheduler.fire(0L);
        verify(report, never()).clearAttachments();
        assertTrue(reports.read("cr-1").isOk());
        assertTrue(upload("cr-1").isOk());
        listener.onCreated(report); // and again after the upload: the accepted report keeps its attachments
        scheduler.fire(0L);
        verify(report, never()).clearAttachments();
    }

    @Test
    public void aSchedulerThatRefusesLeavesNoReservationAndNoHeldReport() {
        final BridgeOps.Scheduler refusing = (task, delay) -> {
            throw new IllegalStateException("no threads");
        };
        final CreatedReportBridge broken = new CreatedReportBridge(runtime.createdReports, sdk, refusing);
        final List<Outcome> out = new ArrayList<>();
        broken.create(600000L, out::add);
        assertReason(Outcome.Reason.FAILED, out.get(0));
        // a scheduler that fails only for the time to live: the report is discarded and the slot stays free
        final BridgeOps.Scheduler failsLate = new BridgeOps.Scheduler() {
            private int calls;

            @Override
            public Runnable schedule(final Runnable task, final long delayMs) {
                if (++calls == 2) {
                    throw new IllegalStateException("no threads");
                }
                return () -> { };
            }
        };
        final CreatedReportBridge late = new CreatedReportBridge(runtime.createdReports, sdk, failsLate);
        late.discarder = Runnable::run;
        out.clear();
        late.create(600000L, out::add);
        assertReason(Outcome.Reason.FAILED, out.get(0));
        verify(made.get(made.size() - 1)).clearAttachments();
        assertTrue("the slot is free", create(600000L).isOk());
    }

    @Test
    public void aSchedulerThatRefusesTheUploadDeadlineFailsTheUploadAndClearsTheReport() {
        final String h = handle();
        final CreatedReportBridge broken = new CreatedReportBridge(runtime.createdReports, sdk, (task, delay) -> {
            throw new IllegalStateException("no threads");
        });
        broken.discarder = Runnable::run;
        final List<Outcome> out = new ArrayList<>();
        broken.upload(h, out::add);
        assertEquals(1, out.size());
        assertReason(Outcome.Reason.FAILED, out.get(0));
        assertTrue("the SDK was not handed the report", uploaded.isEmpty());
        verify(made.get(0)).clearAttachments();
        assertReason(Outcome.Reason.STALE, reports.read(h));
    }

    @Test
    public void aFailingFileStreamIsFailedNotThrown() throws Exception {
        final String h = handle();
        final CreatedReportBridge.FileAccess inner = files;
        reports.files = new CreatedReportBridge.FileAccess() {
            @Override
            public java.io.FileDescriptor open(final String path) throws OpenError {
                return inner.open(path);
            }

            @Override
            public boolean isRegular(final java.io.FileDescriptor descriptor) throws OpenError {
                return inner.isRegular(descriptor);
            }

            @Override
            public java.io.InputStream stream(final java.io.FileDescriptor descriptor) {
                throw new IllegalStateException("secret native text");
            }

            @Override
            public void close(final java.io.FileDescriptor descriptor) {
                inner.close(descriptor);
            }
        };
        assertReason(Outcome.Reason.FAILED, reports.addAttachment(h, "n", null, source(10).getAbsolutePath()));
        assertEquals(openedDescriptors, closedDescriptors);
    }

    @Test
    public void aDiscardThreadThatCannotStartNeverEscapesAnyOperation() {
        reports.discarder = task -> {
            throw new java.util.concurrent.RejectedExecutionException();
        };
        final String h = handle();
        assertTrue(reports.discard(h).isOk());
        final String second = handle();
        reports.release();
        assertReason(Outcome.Reason.STALE, reports.read(second));
        final String third = handle();
        final List<Outcome> stopped = new ArrayList<>();
        ops.stop(stopped::add);
        assertReason(Outcome.Reason.STALE, reports.read(third));
        final String fourth = handle();
        final CreatedReportBridge broken = new CreatedReportBridge(runtime.createdReports, sdk, (task, delay) -> {
            throw new IllegalStateException("no threads");
        });
        broken.discarder = reports.discarder;
        final List<Outcome> out = new ArrayList<>();
        broken.upload(fourth, out::add);
        assertReason(Outcome.Reason.FAILED, out.get(0));
    }

    @Test
    public void aRepeatedStopCompletionNeverReleasesTheNextRunsReport() {
        final List<Runnable> stopDone = new ArrayList<>();
        doAnswer(inv -> {
            stopDone.add(inv.getArgument(0));
            return null;
        }).when(sdk).stop(any());
        ops.stop(o -> { });
        stopDone.get(0).run();
        final String h = handle(); // a new run
        stopDone.get(0).run(); // the SDK calls the same completion again
        assertTrue(reports.read(h).isOk());
    }

    @Test
    public void aDeclineAfterAnAcceptanceKeepsTheAttachments() {
        final String h = handle();
        doAnswer(inv -> {
            final Callback1<Boolean> done = inv.getArgument(1);
            done.run(true);
            done.run(false); // a duplicate answer
            return null;
        }).when(sdk).uploadReport(any(), any());
        assertTrue(upload(h).isOk());
        scheduler.fire(0L);
        verify(made.get(0), never()).clearAttachments();
    }

    @Test
    public void anSdkThatAcceptsAndThenThrowsKeepsTheReportsAttachments() {
        final String h = handle();
        doAnswer(inv -> {
            inv.<Callback1<Boolean>>getArgument(1).run(true);
            throw new IllegalStateException("secret native text");
        }).when(sdk).uploadReport(any(), any());
        assertTrue(upload(h).isOk());
        scheduler.fire(0L);
        verify(made.get(0), never()).clearAttachments();
    }

    @Test
    public void anSdkThatThrowsAfterTheUploadDeadlineStillHasItsAttachmentsCleared() {
        final String h = handle();
        doAnswer(inv -> {
            scheduler.fire(CreatedReportBridge.UPLOAD_TIMEOUT_MS);
            throw new IllegalStateException("secret native text");
        }).when(sdk).uploadReport(any(), any());
        final List<Outcome> out = new ArrayList<>();
        reports.upload(h, out::add);
        assertEquals(1, out.size());
        assertReason(Outcome.Reason.FAILED, out.get(0));
        scheduler.fire(0L);
        verify(made.get(0)).clearAttachments();
    }

    // ---- through the glue ---------------------------------------------------------------------------------

    private static final class Call implements BridgeGlue.Call {
        final Map<String, Object> data = new LinkedHashMap<>();
        final List<String> rejects = new ArrayList<>();
        Map<String, Object> resolved;
        int resolves;

        Call with(final String key, final Object value) {
            data.put(key, value);
            return this;
        }

        @Override
        public Object opt(final String key) {
            return data.get(key);
        }

        @Override
        public void resolve() {
            resolves++;
        }

        @Override
        public void resolveWith(final Map<String, Object> result) {
            resolved = result;
        }

        @Override
        public void rejectCode(final String code) {
            rejects.add(code);
        }
    }

    @Test
    public void theGlueReadsTheContractFieldsAndRejectsWithTheOperationNamed() {
        final BridgeGlue glue = new BridgeGlue(runtime, ops, mock(BridgeGlue.Host.class));
        final Call created = new Call().with("timeToLiveMs", 600000);
        glue.createReport(created);
        assertEquals("cr-1", created.resolved.get("handle"));

        final Call read = new Call().with("handle", "cr-1");
        glue.readReport(read);
        assertNotNull(read.resolved.get("json"));

        final Call update = new Call().with("handle", "cr-1").with("json", "{\"summary\":\"s\"}");
        glue.updateReport(update);
        assertEquals(1, update.resolves);
        verify(made.get(0)).setSummary("s");

        final Call attach = new Call().with("handle", "cr-1").with("name", "n").with("data", "aGk=").with("path", JSONObject.NULL);
        glue.addAttachment(attach);
        assertEquals(1, attach.resolves);
        assertEquals(1, dataAttachments.size());

        final Call badUpdate = new Call().with("handle", "cr-1").with("json", "{\"severity\":9}");
        glue.updateReport(badUpdate);
        assertEquals(Collections.singletonList("bugsee.updateReport.invalid"), badUpdate.rejects);

        final Call up = new Call().with("handle", "cr-1");
        glue.uploadReport(up);
        assertEquals(1, up.resolves);
        final Call again = new Call().with("handle", "cr-1");
        glue.uploadReport(again);
        assertEquals(Collections.singletonList("bugsee.uploadReport.stale"), again.rejects);

        final Call busy = new Call().with("timeToLiveMs", 600000);
        glue.createReport(busy);
        final Call second = new Call().with("timeToLiveMs", 600000);
        glue.createReport(second);
        assertEquals(Collections.singletonList("bugsee.createReport.unavailable"), second.rejects);

        final Call gone = new Call().with("handle", "cr-1");
        glue.discardReport(gone);
        assertEquals(Collections.singletonList("bugsee.discardReport.stale"), gone.rejects);
        final Call discarded = new Call().with("handle", "cr-2");
        glue.discardReport(discarded);
        assertEquals(1, discarded.resolves);
        final Call readGone = new Call().with("handle", "cr-2");
        glue.readReport(readGone);
        assertEquals(Collections.singletonList("bugsee.readReport.stale"), readGone.rejects);
    }
}
