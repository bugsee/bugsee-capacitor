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

    private static class FakeLifecycle implements BridgeOps.SdkPort {
        int launches;
        int stops;
        String token;
        Map<String, Serializable> options;
        Boolean result = Boolean.TRUE;
        boolean throwOnLaunch;
        int deletes;
        boolean lastIntermediate;
        boolean lastBundles;
        Boolean deleteResult = Boolean.TRUE;
        boolean throwOnDelete;
        int deleteCallbacks = 1;

        // data calls (A29)
        final List<String> dataCalls = new ArrayList<>();
        String userId;
        Object attributeValue;
        boolean dropAttributeWrites;
        Map<String, Object> allAttributes = new java.util.LinkedHashMap<>();
        Serializable lastValue;
        String lastName;
        Object lastTraceValue;
        java.util.HashMap<String, Object> lastParams;
        boolean throwOnData;

        private void data(final String call) {
            dataCalls.add(call);
            if (throwOnData) {
                throw new IllegalStateException("secret native text");
            }
        }

        @Override
        public void setUserIdentifier(final String identifier) {
            data("setUserIdentifier");
            userId = identifier;
        }

        @Override
        public String getUserIdentifier() {
            data("getUserIdentifier");
            return userId;
        }

        @Override
        public void clearUserIdentifier() {
            data("clearUserIdentifier");
            userId = null;
        }

        @Override
        public void setAttribute(final String name, final Serializable value) {
            data("setAttribute");
            lastName = name;
            lastValue = value;
            if (!dropAttributeWrites) {
                attributeValue = value;
            }
        }

        @Override
        public Object getAttribute(final String name) {
            data("getAttribute");
            lastName = name;
            return attributeValue;
        }

        @Override
        public Map<String, Object> getAllAttributes() {
            data("getAllAttributes");
            return allAttributes;
        }

        // launch options (A42)
        Map<String, Object> launchOptions = new java.util.LinkedHashMap<>();
        Map<String, Object> hostLaunchOptions = new java.util.LinkedHashMap<>();

        @Override
        public Map<String, Object> getLaunchOptions() {
            data("getLaunchOptions");
            return launchOptions;
        }

        @Override
        public Map<String, Object> getHostLaunchOptions() {
            data("getHostLaunchOptions");
            return hostLaunchOptions;
        }

        @Override
        public void clearAttribute(final String name) {
            data("clearAttribute");
            lastName = name;
        }

        @Override
        public void clearAllAttributes() {
            data("clearAllAttributes");
        }

        @Override
        public void event(final String name, final java.util.HashMap<String, Object> params) {
            data("event");
            lastName = name;
            lastParams = params;
        }

        @Override
        public void trace(final String name, final Object value) {
            data("trace");
            lastName = name;
            lastTraceValue = value;
        }

        // blackout (A34)
        boolean blackout;

        @Override
        public void startBlackout() {
            data("startBlackout");
            blackout = true;
        }

        @Override
        public void endBlackout() {
            data("endBlackout");
            blackout = false;
        }

        @Override
        public boolean isBlackout() {
            data("isBlackout");
            return blackout;
        }

        @Override
        public void captureViewHierarchy() {
            data("captureViewHierarchy");
        }

        // report colors (A49)
        final Map<String, Integer> reportColors = new java.util.LinkedHashMap<>();

        @Override
        public void setReportColor(final String key, final int argb) {
            data("setReportColor:" + key);
            reportColors.put(key, Integer.valueOf(argb));
        }

        @Override
        public Integer getReportColor(final String key) {
            data("getReportColor:" + key);
            return reportColors.get(key);
        }

        // error calls (A30)
        final List<String> errorCalls = new ArrayList<>();
        final List<Throwable> thrown = new ArrayList<>();
        String lastDomain;
        int lastSkip = -99;
        boolean throwOnError;

        private void error(final String call, final Throwable t) {
            errorCalls.add(call);
            thrown.add(t);
            if (throwOnError) {
                throw new IllegalStateException("secret native text");
            }
        }

        @Override
        public void logException(final Throwable t) {
            error("logException", t);
        }

        @Override
        public void logException(final Throwable t, final String domain, final int skipFrames) {
            lastDomain = domain;
            lastSkip = skipFrames;
            error("logException3", t);
        }

        @Override
        public void logUnhandledException(final Throwable t) {
            error("logUnhandledException", t);
        }

        @Override
        public void testCrash() {
            error("testCrash", null);
        }

        // report calls (A31)
        final List<String> reportCalls = new ArrayList<>();
        com.bugsee.library.contracts.options.IssueSeverity lastSeverity;
        List<String> lastLabels;
        String lastSummary;
        String lastDescription;
        Boolean lastVideo;
        boolean throwOnReport;

        private void report(final String call) {
            reportCalls.add(call);
            if (throwOnReport) {
                throw new IllegalStateException("secret native text");
            }
        }

        @Override
        public void upload(final String summary, final String description,
                           final com.bugsee.library.contracts.options.IssueSeverity severity, final List<String> labels,
                           final boolean videoIncluded) {
            lastSummary = summary;
            lastDescription = description;
            lastSeverity = severity;
            lastLabels = labels;
            lastVideo = videoIncluded;
            report("upload");
        }

        @Override
        public void showReportDialog(final String summary, final String description,
                                     final com.bugsee.library.contracts.options.IssueSeverity severity,
                                     final ArrayList<String> labels) {
            lastSummary = summary;
            lastDescription = description;
            lastSeverity = severity;
            lastLabels = labels;
            report("showReportDialog");
        }

        String lastTitle;
        String lastBody;
        Map<String, String> lastFields;
        Boolean lastUrgent;

        @Override
        public void notify(final String title, final String body, final com.bugsee.library.contracts.options.IssueSeverity severity,
                           final Map<String, String> fields, final boolean urgent) {
            lastTitle = title;
            lastBody = body;
            lastSeverity = severity;
            lastFields = fields;
            lastUrgent = urgent;
            report("notify");
        }

        @Override
        public void createReport(final com.bugsee.library.contracts.reporting.ReportCreationListener listener) {}

        @Override
        public void uploadReport(final com.bugsee.library.contracts.reporting.Report report,
                     final com.bugsee.library.contracts.common.Callback1<Boolean> done) {}

        @Override
        public com.bugsee.library.contracts.performance.Transaction startTransaction(final String name, final String operation,
                final java.util.Map<String, Object> attributes) {
            return null;
        }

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

        @Override
        public void deleteCollectedData(final boolean intermediate, final boolean bundles, final Callback1<Boolean> done) {
            deletes++;
            lastIntermediate = intermediate;
            lastBundles = bundles;
            if (throwOnDelete) {
                throw new IllegalStateException("secret native text");
            }
            for (int i = 0; i < deleteCallbacks; i++) {
                done.run(deleteResult);
            }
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
    /** What testNativeCrash hands to the uncaught executor (production: posted to the main looper). */
    private final List<Runnable> posted = new ArrayList<>();

    @Before
    public void setUp() {
        sdk = new FakeSdk();
        runtime = TestSupport.runtime(new FakeEnv(), sdk);
        lifecycle = new FakeLifecycle();
        scheduler = new ManualScheduler();
        ops = new BridgeOps(runtime, new ChannelBridge(runtime.registry, () -> null), lifecycle, scheduler, posted::add);
        // The mock Context cannot be read, which now refuses a launch (fail closed); a test of the real source says so itself.
        ops.endpointSource = c -> null;
    }

    private Outcome launch(final Object token, final Object optionsJson) {
        final List<Outcome> out = new ArrayList<>();
        ops.launch(org.mockito.Mockito.mock(Context.class), token, optionsJson, out::add);
        assertEquals("launch answers exactly once", 1, out.size());
        return out.get(0);
    }

    @Test
    public void launchWithoutACrashMaskSendsNoMaskSoTheSdkDefaultApplies() {
        assertTrue(launch("T", "{\"com.bugsee.option.capture.logs\":true}").isOk());
        assertEquals(1, lifecycle.launches);
        assertFalse("no mask is invented", lifecycle.options.containsKey(CRASH));
        assertEquals(Boolean.TRUE, lifecycle.options.get("com.bugsee.option.capture.logs"));
        assertTrue(launch("T", "{}").isOk());
        assertEquals(2, lifecycle.launches);
        assertTrue("an empty option map reaches the SDK", lifecycle.options.isEmpty());
        assertTrue(launch("T", "{\"" + CRASH + "\":null}").isOk());
        assertFalse("a JSON null mask is unset", lifecycle.options.containsKey(CRASH));
        // a mask that is given is still type-checked
        assertEquals(Outcome.Reason.INVALID, launch("T", "{\"" + CRASH + "\":\"all\"}").reason);
        assertEquals(3, lifecycle.launches);
    }

    private static final String ENDPOINT_KEY = "com.bugsee.option.$$ENDPOINT";

    @Test
    public void aConfiguredDevelopmentEndpointIsSentUnderTheHiddenKey() {
        ops.endpointSource = c -> "https://staging.example.invalid";
        assertTrue(launch("T", "{\"" + CRASH + "\":128}").isOk());
        assertEquals("https://staging.example.invalid", lifecycle.options.get(ENDPOINT_KEY));
        assertEquals(Integer.valueOf(128), lifecycle.options.get(CRASH));
    }

    @Test
    public void noConfiguredEndpointSendsNoEndpointKey() {
        ops.endpointSource = c -> null;
        assertTrue(launch("T", "{\"" + CRASH + "\":128}").isOk());
        assertFalse(lifecycle.options.containsKey(ENDPOINT_KEY));
    }

    @Test
    public void aBadConfiguredEndpointRefusesTheLaunchInsteadOfUsingTheDefaultBackend() {
        ops.endpointSource = c -> {
            throw new DebugEndpoint.Invalid();
        };
        assertEquals(Outcome.Reason.INVALID, launch("T", "{\"" + CRASH + "\":128}").reason);
        assertEquals(0, lifecycle.launches);
    }

    @Test
    public void anEndpointThatCannotBeReadRefusesTheLaunchInsteadOfUsingTheDefaultBackend() {
        ops.endpointSource = c -> {
            throw new DebugEndpoint.Unreadable();
        };
        assertEquals(Outcome.Reason.UNAVAILABLE, launch("T", "{\"" + CRASH + "\":128}").reason);
        assertEquals(0, lifecycle.launches);
        ops.endpointSource = c -> {
            throw new IllegalStateException();
        };
        assertEquals(Outcome.Reason.UNAVAILABLE, launch("T", "{\"" + CRASH + "\":128}").reason);
        assertEquals(0, lifecycle.launches);
    }

    @Test
    public void theEndpointStillCannotComeFromTheLaunchOptionsEvenWhenOneIsConfigured() {
        ops.endpointSource = c -> "https://staging.example.invalid";
        assertEquals(Outcome.Reason.INVALID,
                launch("T", "{\"" + CRASH + "\":128,\"" + ENDPOINT_KEY + "\":\"https://other.example.invalid\"}").reason);
        assertEquals(0, lifecycle.launches);
    }

    @Test
    public void theBuildTokenFingerprintIsWhatTheSourceHoldsAndNeverAFailureWhenThereIsNone() {
        final Context context = org.mockito.Mockito.mock(Context.class);
        ops.fingerprintSource = c -> {
            assertSame(context, c);
            return "0123456789abcdef";
        };
        final Outcome some = ops.getBuildTokenFingerprint(context);
        assertTrue(some.isOk());
        assertEquals("0123456789abcdef", some.result.get("fingerprint"));
        ops.fingerprintSource = c -> "";
        assertEquals("", ops.getBuildTokenFingerprint(context).result.get("fingerprint"));
        ops.fingerprintSource = c -> null;
        assertEquals("", ops.getBuildTokenFingerprint(context).result.get("fingerprint"));
        ops.fingerprintSource = c -> {
            throw new IllegalStateException("native text that must not travel");
        };
        assertEquals(Outcome.Reason.FAILED, ops.getBuildTokenFingerprint(context).reason);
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
    public void launchForwardsListedOptionsOnlyAndRejectsAnyOtherKeyWhole() {
        final Outcome o = launch("TOKEN", "{\"" + CRASH + "\":3,\"com.bugsee.option.capture.logs\":false}");
        assertTrue(o.isOk());
        assertEquals("TOKEN", lifecycle.token);
        assertEquals(Integer.valueOf(3), lifecycle.options.get(CRASH));
        assertEquals(Boolean.FALSE, lifecycle.options.get("com.bugsee.option.capture.logs"));
        assertEquals(2, lifecycle.options.size());
        final int launches = lifecycle.launches;
        for (final String key : new String[] {"com.bugsee.option.$$internal-example", "com.bugsee.option.not.a.key", "ShakeToReport"}) {
            final Outcome bad = launch("TOKEN", "{\"" + CRASH + "\":3,\"" + key + "\":1}");
            assertEquals(key, Outcome.Reason.INVALID, bad.reason);
            assertEquals("bugsee.launch.invalid", Outcome.code("launch", bad.reason));
        }
        assertEquals("a rejected launch never reaches the SDK", launches, lifecycle.launches);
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

    private Outcome delete(final Object intermediate, final Object bundles) {
        final List<Outcome> out = new ArrayList<>();
        ops.deleteCollectedData(intermediate, bundles, out::add);
        assertEquals("delete answers exactly once", 1, out.size());
        return out.get(0);
    }

    @Test
    public void deleteForwardsBothFlagsAndResolvesWhenTheSdkSaysTrue() {
        assertTrue(delete(true, false).isOk());
        assertEquals(1, lifecycle.deletes);
        assertTrue(lifecycle.lastIntermediate);
        assertFalse(lifecycle.lastBundles);
        assertTrue(delete(false, true).isOk());
        assertFalse(lifecycle.lastIntermediate);
        assertTrue(lifecycle.lastBundles);
    }

    @Test
    public void deleteTheSdkRefusedIsFailedNotOk() {
        lifecycle.deleteResult = Boolean.FALSE;
        assertEquals(Outcome.Reason.FAILED, delete(true, true).reason);
        lifecycle.deleteResult = null;
        assertEquals(Outcome.Reason.FAILED, delete(true, true).reason);
    }

    @Test
    public void deleteRejectsAnythingButTwoBooleansAndNeverCallsTheSdk() {
        final Object[][] bad = {{null, true}, {true, null}, {"true", true}, {true, 1}, {1, 0}};
        for (final Object[] pair : bad) {
            assertEquals(Outcome.Reason.INVALID, delete(pair[0], pair[1]).reason);
        }
        assertEquals(0, lifecycle.deletes);
    }

    @Test
    public void deleteAThrowingSdkIsFailed() {
        lifecycle.throwOnDelete = true;
        assertEquals(Outcome.Reason.FAILED, delete(true, true).reason);
    }

    @Test
    public void deleteACallbackThatFiresTwiceAnswersOnce() {
        lifecycle.deleteCallbacks = 2;
        assertTrue(delete(true, true).isOk());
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
        final BridgeOps throwing = new BridgeOps(runtime, null, new FakeLifecycle() {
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

    // ---- user identifier (A29) ----

    @Test
    public void setUserIdentifierForwardsANonEmptyStringAndResolves() {
        assertTrue(ops.setUserIdentifier("user-1").isOk());
        assertEquals("user-1", lifecycle.userId);
        assertEquals(1, lifecycle.dataCalls.size());
    }

    @Test
    public void setUserIdentifierRejectsAnythingButANonEmptyStringAndNeverCallsTheSdk() {
        final Object[] bad = {null, "", 7, true, org.json.JSONObject.NULL, new Object()};
        for (final Object b : bad) {
            final Outcome o = ops.setUserIdentifier(b);
            assertEquals(Outcome.Reason.INVALID, o.reason);
            assertEquals("bugsee.setUserIdentifier.invalid", Outcome.code("setUserIdentifier", o.reason));
        }
        assertTrue(lifecycle.dataCalls.isEmpty());
    }

    @Test
    public void getUserIdentifierResolvesWithTheIdentifierOrNull() {
        lifecycle.userId = "abc";
        final Outcome o = ops.getUserIdentifier();
        assertTrue(o.isOk());
        assertEquals(1, o.result.size());
        assertEquals("abc", o.result.get("identifier"));
        lifecycle.userId = null;
        final Outcome none = ops.getUserIdentifier();
        assertTrue(none.isOk());
        assertTrue("the key is present with a null value", none.result.containsKey("identifier"));
        assertNull(none.result.get("identifier"));
    }

    @Test
    public void clearUserIdentifierCallsTheSdkAndResolvesPlain() {
        lifecycle.userId = "abc";
        final Outcome o = ops.clearUserIdentifier();
        assertTrue(o.isOk());
        assertNull(o.result);
        assertNull(lifecycle.userId);
    }

    @Test
    public void identifierCallsThatThrowAreFailedAndCarryNothingFromTheException() {
        lifecycle.throwOnData = true;
        final Outcome[] outs = {ops.setUserIdentifier("x"), ops.getUserIdentifier(), ops.clearUserIdentifier()};
        final String[] names = {"setUserIdentifier", "getUserIdentifier", "clearUserIdentifier"};
        for (int i = 0; i < outs.length; i++) {
            assertEquals(names[i], Outcome.Reason.FAILED, outs[i].reason);
            assertNull(outs[i].result);
            assertEquals("bugsee." + names[i] + ".failed", Outcome.code(names[i], outs[i].reason));
        }
    }

    // ---- scalar attributes and traces (A29) ----

    private static final Object[] BAD_NAMES = {null, "", 5, true, org.json.JSONObject.NULL};

    private static final String[] NOT_ONE_SCALAR = {
            "null", "NaN", "-NaN", "Infinity", "-Infinity", "[1]", "[]", "{}", "{\"a\":1}", "", "   ", "abc", "'x'",
            "\"unterminated", "1 2", "\"a\" \"b\"", "\"a\",", "01", "+1", ".5", "1.", "0x10", "1e999", "-1e999", "tru",
            "True", "\"bad\\q\"", "\"bad\\u12\"", "\"tab\tinside\"", "1,2", "--1", "1e", "[\"a\"]", "\"a\"x"
    };

    private void assertScalar(final Serializable expected, final String json) {
        lifecycle.dataCalls.clear();
        final Outcome o = ops.setAttribute("k", json);
        assertTrue(json, o.isOk());
        assertEquals(json, expected, lifecycle.lastValue);
        assertEquals(json, expected.getClass(), lifecycle.lastValue.getClass());
        assertEquals("k", lifecycle.lastName);
        lifecycle.lastTraceValue = null;
        assertTrue(json, ops.trace("k", json).isOk());
        assertEquals(json, expected, lifecycle.lastTraceValue);
        assertEquals(json, expected.getClass(), lifecycle.lastTraceValue.getClass());
    }

    @Test
    public void setAttributeAndTracePassStringsAndBooleans() {
        assertScalar("abc", "\"abc\"");
        assertScalar("", "\"\"");
        assertScalar("a\"b\\c\n\u00e9", "\"a\\\"b\\\\c\\n\\u00e9\"");
        assertScalar("caf\u00e9 \ud83d\ude00", "\"caf\u00e9 \ud83d\ude00\"");
        assertScalar(Boolean.TRUE, "true");
        assertScalar(Boolean.FALSE, " false ");
    }

    @Test
    public void anIntegralNumberInTheLongRangeIsAnIntegerAnythingElseADouble() {
        assertScalar(Long.valueOf(5), "5");
        assertScalar(Long.valueOf(-3), "-3");
        assertScalar(Long.valueOf(0), "0");
        assertScalar(Long.valueOf(3), "3.0");
        assertScalar(Long.valueOf(1000), "1e3");
        assertScalar(Long.valueOf(9007199254740993L), "9007199254740993");
        assertScalar(Long.valueOf(Long.MAX_VALUE), "9223372036854775807");
        assertScalar(Long.valueOf(Long.MIN_VALUE), "-9223372036854775808");
        assertScalar(Double.valueOf(5.5), "5.5");
        assertScalar(Double.valueOf(-0.25), "-0.25");
        assertScalar(Double.valueOf(1.5e300), "1.5e300");
        // beyond the long range an integral value is a double
        assertScalar(Double.valueOf(9.223372036854775808E18), "9223372036854775808");
        assertScalar(Double.valueOf(-9.223372036854775809E18), "-9223372036854775809");
        assertScalar(Double.valueOf(1e19), "1e19");
        assertScalar(Double.valueOf(1.2345678901234567890E19), "12345678901234567890");
    }

    @Test
    public void aNumberReachesTheSdkAtFullPrecision() {
        // #159: the wrapper hands the SDK the value as sent (a Double is never narrowed to a Float, an integer stays a Long); what the
        // SDK keeps in the report afterwards is the SDK's own business (contract A45).
        assertScalar(Double.valueOf(0.1), "0.1");
        assertScalar(Double.valueOf(3.141592653589793), "3.141592653589793");
        assertScalar(Double.valueOf(1e-7), "1e-7");
        assertScalar(Double.valueOf(1e20), "100000000000000000000");
        assertScalar(Long.valueOf(123456789L), "123456789");
        assertScalar(Long.valueOf(9007199254740991L), "9007199254740991");
    }

    @Test
    public void setAttributeAndTraceRejectAnythingButOneScalar() {
        for (final String json : NOT_ONE_SCALAR) {
            final Outcome a = ops.setAttribute("k", json);
            assertEquals("setAttribute " + json, Outcome.Reason.INVALID, a.reason);
            final Outcome t = ops.trace("k", json);
            assertEquals("trace " + json, Outcome.Reason.INVALID, t.reason);
        }
        assertEquals(Outcome.Reason.INVALID, ops.setAttribute("k", null).reason);
        assertEquals(Outcome.Reason.INVALID, ops.setAttribute("k", org.json.JSONObject.NULL).reason);
        assertEquals(Outcome.Reason.INVALID, ops.setAttribute("k", 5).reason);
        assertEquals(Outcome.Reason.INVALID, ops.trace("k", true).reason);
        assertTrue("the SDK is never called for a rejected input", lifecycle.dataCalls.isEmpty());
    }

    @Test
    public void aWriteTheSdkDroppedIsFailedAndNeverResolvesOk() {
        lifecycle.attributeValue = "old";
        lifecycle.dropAttributeWrites = true;
        final Outcome o = ops.setAttribute("k", "\"new\"");
        assertEquals(Outcome.Reason.FAILED, o.reason);
        assertEquals("bugsee.setAttribute.failed", Outcome.code("setAttribute", o.reason));
        assertNull(o.result);
        assertEquals(java.util.Arrays.asList("setAttribute", "getAttribute"), lifecycle.dataCalls);
        // nothing at all stored for the name
        lifecycle.attributeValue = null;
        assertEquals(Outcome.Reason.FAILED, ops.setAttribute("k", "1").reason);
    }

    @Test
    public void aWriteIsKeptWhenTheSdkReadsBackTheSameKind() {
        assertTrue(BridgeOps.keptAsSent("a", "a"));
        assertTrue(BridgeOps.keptAsSent(Boolean.TRUE, Boolean.TRUE));
        assertTrue(BridgeOps.keptAsSent(Long.valueOf(5), Long.valueOf(5)));
        assertTrue(BridgeOps.keptAsSent(Long.valueOf(5), Integer.valueOf(5)));
        assertTrue(BridgeOps.keptAsSent(Long.valueOf(Long.MAX_VALUE), Long.valueOf(Long.MAX_VALUE)));
        assertTrue(BridgeOps.keptAsSent(Double.valueOf(0.1), Double.valueOf(0.1)));
    }

    @Test
    public void aWriteIsNotKeptWhenTheReadBackIsAbsentOtherOrOfAnotherKind() {
        assertFalse(BridgeOps.keptAsSent("a", null));
        assertFalse(BridgeOps.keptAsSent("a", "b"));
        assertFalse(BridgeOps.keptAsSent("1", Long.valueOf(1)));
        assertFalse(BridgeOps.keptAsSent(Boolean.TRUE, "true"));
        assertFalse(BridgeOps.keptAsSent(Boolean.TRUE, Long.valueOf(1)));
        assertFalse(BridgeOps.keptAsSent(Long.valueOf(1), Boolean.TRUE));
        assertFalse(BridgeOps.keptAsSent(Long.valueOf(5), Long.valueOf(6)));
        assertFalse(BridgeOps.keptAsSent(Long.valueOf(1), Double.valueOf(1.0)));
        assertFalse(BridgeOps.keptAsSent(Double.valueOf(1.5), Long.valueOf(1)));
        assertFalse(BridgeOps.keptAsSent(Double.valueOf(1.5), Double.valueOf(2.5)));
        assertFalse(BridgeOps.keptAsSent(Double.valueOf(1.5), "1.5"));
        // a 32-bit float read-back is the copy loaded from storage, not this write; a nearby double is another value
        assertFalse(BridgeOps.keptAsSent(Double.valueOf(0.1), Float.valueOf(0.1f)));
        assertFalse(BridgeOps.keptAsSent(Double.valueOf(0.1000000000000001), Double.valueOf(0.1)));
        assertFalse(BridgeOps.keptAsSent(Double.valueOf(-1e300), Double.valueOf(-2e300)));
    }

    @Test
    public void setAttributeAndTraceRejectAMissingOrBadName() {
        for (final Object name : BAD_NAMES) {
            final Outcome a = ops.setAttribute(name, "1");
            assertEquals(Outcome.Reason.INVALID, a.reason);
            assertEquals("bugsee.setAttribute.invalid", Outcome.code("setAttribute", a.reason));
            final Outcome t = ops.trace(name, "1");
            assertEquals(Outcome.Reason.INVALID, t.reason);
            assertEquals("bugsee.trace.invalid", Outcome.code("trace", t.reason));
        }
        assertTrue(lifecycle.dataCalls.isEmpty());
    }

    @Test
    public void setAttributeAndTraceFailedWhenTheSdkThrows() {
        lifecycle.throwOnData = true;
        final Outcome a = ops.setAttribute("k", "1");
        final Outcome t = ops.trace("k", "\"x\"");
        assertEquals(Outcome.Reason.FAILED, a.reason);
        assertEquals(Outcome.Reason.FAILED, t.reason);
        assertEquals("bugsee.setAttribute.failed", Outcome.code("setAttribute", a.reason));
        assertEquals("bugsee.trace.failed", Outcome.code("trace", t.reason));
        assertNull(a.result);
    }

    // ---- reading and clearing attributes (A29) ----

    private String attributeJson(final Object sdkValue) {
        lifecycle.attributeValue = sdkValue;
        final Outcome o = ops.getAttribute("k");
        assertTrue(o.isOk());
        assertEquals(1, o.result.size());
        assertTrue("json is always present", o.result.containsKey("json"));
        assertEquals("k", lifecycle.lastName);
        return (String) o.result.get("json");
    }

    @Test
    public void getAttributeResolvesWithTheJsonTextOfTheScalar() {
        assertEquals("\"x\"", attributeJson("x"));
        assertEquals("\"a\\\"b\\n\"", attributeJson("a\"b\n"));
        assertEquals("5", attributeJson(Long.valueOf(5)));
        assertEquals("7", attributeJson(Integer.valueOf(7)));
        assertEquals("true", attributeJson(Boolean.TRUE));
        assertEquals("false", attributeJson(Boolean.FALSE));
        assertEquals(2.5, Double.parseDouble(attributeJson(Double.valueOf(2.5))), 0.0);
        assertEquals(1.0E10, Double.parseDouble(attributeJson(Double.valueOf(1.0E10))), 0.0);
        assertEquals(Long.MAX_VALUE, Long.parseLong(attributeJson(Long.valueOf(Long.MAX_VALUE))));
    }

    @Test
    public void getAttributeOfAnAbsentNameIsJsonNull() {
        assertNull(attributeJson(null));
    }

    @Test
    public void getAttributeOfAValueThatIsNotAScalarIsJsonNull() {
        assertNull(attributeJson(new ArrayList<Object>()));
        assertNull(attributeJson(new java.util.HashMap<String, Object>()));
        assertNull(attributeJson(Double.valueOf(Double.NaN)));
        assertNull(attributeJson(Double.valueOf(Double.POSITIVE_INFINITY)));
        assertNull(attributeJson(new Object()));
    }

    @Test
    public void getAttributeRejectsABadNameAndFailsCodeOnlyWhenTheSdkThrows() {
        for (final Object name : BAD_NAMES) {
            assertEquals(Outcome.Reason.INVALID, ops.getAttribute(name).reason);
        }
        assertTrue(lifecycle.dataCalls.isEmpty());
        lifecycle.throwOnData = true;
        final Outcome o = ops.getAttribute("k");
        assertEquals(Outcome.Reason.FAILED, o.reason);
        assertNull(o.result);
        assertEquals("bugsee.getAttribute.failed", Outcome.code("getAttribute", o.reason));
    }

    private org.json.JSONObject allAttributes() throws Exception {
        final Outcome o = ops.getAllAttributes();
        assertTrue(o.isOk());
        assertEquals(1, o.result.size());
        return new org.json.JSONObject((String) o.result.get("json"));
    }

    @Test
    public void getAllAttributesResolvesWithAJsonObjectOfTheScalarsAndLeavesOutTheRest() throws Exception {
        lifecycle.allAttributes.put("s", "text \"q\"\n");
        lifecycle.allAttributes.put("n", Long.valueOf(42));
        lifecycle.allAttributes.put("d", Double.valueOf(2.5));
        lifecycle.allAttributes.put("b", Boolean.TRUE);
        lifecycle.allAttributes.put("list", new ArrayList<Object>());
        lifecycle.allAttributes.put("map", new java.util.HashMap<String, Object>());
        lifecycle.allAttributes.put("nul", null);
        lifecycle.allAttributes.put("nan", Double.valueOf(Double.NaN));
        lifecycle.allAttributes.put("odd", new Object());
        final org.json.JSONObject all = allAttributes();
        assertEquals(4, all.length());
        assertEquals("text \"q\"\n", all.getString("s"));
        assertEquals(42L, all.getLong("n"));
        assertEquals(2.5, all.getDouble("d"), 0.0);
        assertTrue(all.getBoolean("b"));
    }

    @Test
    public void getAllAttributesWithNoneIsTheEmptyObjectText() {
        assertEquals("{}", ops.getAllAttributes().result.get("json"));
        lifecycle.allAttributes = null;
        assertEquals("{}", ops.getAllAttributes().result.get("json"));
    }

    // ---- launch options (A42) ----

    @Test
    public void theCrashSignalsKeyIsTheSdkOptionString() {
        assertEquals("com.bugsee.option.capture.crash-signals", CRASH);
    }

    private org.json.JSONObject options(final Outcome o) throws Exception {
        assertTrue(o.isOk());
        assertEquals(1, o.result.size());
        return new org.json.JSONObject((String) o.result.get("json"));
    }

    @Test
    public void launchOptionsAreReportedAsJsonWithInternalKeysAndTheWrapperMapLeftOut() throws Exception {
        lifecycle.launchOptions.put("com.bugsee.option.capture.logs", Boolean.TRUE);
        lifecycle.launchOptions.put("com.bugsee.option.$$ENDPOINT", "https://example.invalid");
        lifecycle.launchOptions.put("$$WRAPPER", new java.util.HashMap<String, Object>());
        lifecycle.launchOptions.put("com.bugsee.option.a$$b", Integer.valueOf(1));
        lifecycle.launchOptions.put("wrapper_info", new java.util.HashMap<String, Object>());
        lifecycle.launchOptions.put("com.bugsee.option.config.max-data-size", Integer.valueOf(150));
        final org.json.JSONObject json = options(ops.getLaunchOptions());
        assertEquals(2, json.length());
        assertTrue(json.getBoolean("com.bugsee.option.capture.logs"));
        assertEquals(150L, json.getLong("com.bugsee.option.config.max-data-size"));
        assertEquals(java.util.Collections.singletonList("getLaunchOptions"), lifecycle.dataCalls);
    }

    @Test
    public void hostLaunchOptionsAreAnotherReadWithTheSameRules() throws Exception {
        lifecycle.launchOptions.put("com.bugsee.option.capture.logs", Boolean.TRUE);
        lifecycle.hostLaunchOptions.put("com.bugsee.option.capture.video", Boolean.FALSE);
        lifecycle.hostLaunchOptions.put("com.bugsee.option.$$DEBUG", Boolean.TRUE);
        final org.json.JSONObject json = options(ops.getHostLaunchOptions());
        assertEquals(1, json.length());
        assertFalse(json.getBoolean("com.bugsee.option.capture.video"));
        assertEquals(java.util.Collections.singletonList("getHostLaunchOptions"), lifecycle.dataCalls);
    }

    @Test
    public void optionValuesAreNormalisedAndWhatHasNoJsonFormIsLeftOut() throws Exception {
        final Map<String, Object> m = lifecycle.launchOptions;
        m.put("f", Float.valueOf(0.1f));
        m.put("f2", Float.valueOf(1.5e10f));
        // A float whose shortest decimal needs nine digits (1.04815894e18); its binary widening is 1.0481589372007219E18.
        m.put("f9", Float.valueOf(Float.intBitsToFloat(0x5d68bcf0)));
        m.put("d", Double.valueOf(0.1));
        m.put("i", Integer.valueOf(-3));
        m.put("l", Long.valueOf(1L << 40));
        m.put("s", Short.valueOf((short) 2));
        m.put("by", Byte.valueOf((byte) 1));
        m.put("str", "q\"\n\u0001");
        m.put("enum", Thread.State.RUNNABLE);
        m.put("nan", Double.valueOf(Double.NaN));
        m.put("finf", Float.valueOf(Float.POSITIVE_INFINITY));
        m.put("nul", null);
        m.put("date", new java.util.Date(0));
        m.put("prim", new int[] {1, 2});
        m.put("bytes", new byte[] {1});
        m.put("big", new java.math.BigDecimal("2.5"));
        m.put("set", new java.util.LinkedHashSet<Object>(java.util.Arrays.asList("a")));
        m.put("obj", new Object());
        final org.json.JSONObject json = options(ops.getLaunchOptions());
        assertEquals("0.1", String.valueOf(json.get("f")));
        assertEquals(1.5e10, json.getDouble("f2"), 0.0);
        assertEquals(1.04815894e18, json.getDouble("f9"), 0.0);
        assertEquals(0.1, json.getDouble("d"), 0.0);
        assertEquals(-3, json.getInt("i"));
        assertEquals(1L << 40, json.getLong("l"));
        assertEquals(2, json.getInt("s"));
        assertEquals(1, json.getInt("by"));
        assertEquals("q\"\n\u0001", json.getString("str"));
        assertEquals("RUNNABLE", json.getString("enum"));
        assertEquals(java.util.Arrays.asList("big", "by", "d", "enum", "f", "f2", "f9", "i", "l", "prim", "s", "set", "str"), sortedKeys(json));
        assertEquals(2, json.getJSONArray("prim").length());
        assertEquals(2.5, json.getDouble("big"), 0.0);
        assertEquals("a", json.getJSONArray("set").getString(0));
    }

    private static List<String> sortedKeys(final org.json.JSONObject json) {
        final List<String> keys = new ArrayList<>();
        final java.util.Iterator<String> it = json.keys();
        while (it.hasNext()) {
            keys.add(it.next());
        }
        java.util.Collections.sort(keys);
        return keys;
    }

    @Test
    public void nestedMapsAndListsAreKeptAndInternalKeysOnlyMatterAtTheTopLevel() throws Exception {
        final Map<String, Object> inner = new java.util.LinkedHashMap<>();
        inner.put("$$kept", "x");
        inner.put("n", Float.valueOf(2.5f));
        inner.put("bad", new Object());
        inner.put("deep", java.util.Arrays.asList("a", Integer.valueOf(2), null, new Object(), java.util.Collections.singletonMap("k", Boolean.TRUE)));
        lifecycle.launchOptions.put("m", inner);
        lifecycle.launchOptions.put("arr", new Object[] {"x", Long.valueOf(7)});
        final org.json.JSONObject json = options(ops.getLaunchOptions());
        final org.json.JSONObject m = json.getJSONObject("m");
        assertEquals("x", m.getString("$$kept"));
        assertEquals(2.5, m.getDouble("n"), 0.0);
        assertFalse(m.has("bad"));
        final org.json.JSONArray deep = m.getJSONArray("deep");
        assertEquals(3, deep.length());
        assertEquals("a", deep.getString(0));
        assertEquals(2, deep.getInt(1));
        assertTrue(deep.getJSONObject(2).getBoolean("k"));
        assertEquals(2, json.getJSONArray("arr").length());
    }

    @Test
    public void theOptionsInEffectAreTheDefaultsWithTheSetLaidOverThem() {
        final Map<String, Serializable> defaults = new java.util.HashMap<>();
        defaults.put("a", "default");
        defaults.put("b", Integer.valueOf(1));
        final Map<String, Serializable> set = new java.util.HashMap<>();
        set.put("a", "host");
        set.put("c", Boolean.TRUE);
        set.put("b", null);
        final Map<String, Serializable> merged = BridgeOps.mergeOptions(defaults, set);
        assertEquals(3, merged.size());
        assertEquals(Boolean.TRUE, merged.get("c"));
        assertEquals("host", merged.get("a"));
        assertEquals(Integer.valueOf(1), merged.get("b"));
        assertEquals(2, BridgeOps.mergeOptions(defaults, null).size());
        assertTrue(BridgeOps.mergeOptions(null, null).isEmpty());
    }

    @Test
    public void nestingIsCutAtTheSameDepthAsOnIos() throws Exception {
        Object nested = "leaf";
        for (int i = 0; i < ReportedOptions.MAX_DEPTH + 3; i++) {
            nested = java.util.Collections.singletonMap("n", nested);
        }
        lifecycle.launchOptions.put("deep", nested);
        org.json.JSONObject cursor = options(ops.getLaunchOptions()).getJSONObject("deep");
        int maps = 1;
        while (cursor.has("n")) {
            cursor = cursor.getJSONObject("n");
            maps++;
        }
        assertEquals(ReportedOptions.MAX_DEPTH, maps);
        assertEquals(0, cursor.length());
    }

    @Test
    public void aSelfContainingMapIsCutOffInsteadOfRecursingForever() throws Exception {
        final Map<String, Object> loop = new java.util.LinkedHashMap<>();
        loop.put("self", loop);
        loop.put("ok", Boolean.TRUE);
        lifecycle.launchOptions.put("loop", loop);
        final org.json.JSONObject json = options(ops.getLaunchOptions());
        org.json.JSONObject cursor = json.getJSONObject("loop");
        assertTrue(cursor.getBoolean("ok"));
        int maps = 1;
        while (cursor.has("self")) {
            cursor = cursor.getJSONObject("self");
            maps++;
        }
        assertEquals(ReportedOptions.MAX_DEPTH, maps);
        assertEquals(0, cursor.length());
    }

    @Test
    public void emptyAndNullAnswersAndNonStringKeys() throws Exception {
        assertEquals("{}", ops.getLaunchOptions().result.get("json"));
        lifecycle.launchOptions = null;
        final Outcome o = ops.getLaunchOptions();
        assertEquals(Outcome.Reason.FAILED, o.reason);
        assertNull(o.result);
        lifecycle.hostLaunchOptions = null;
        assertEquals("{}", ops.getHostLaunchOptions().result.get("json"));
        final Map<Object, Object> odd = new java.util.HashMap<>();
        odd.put(Integer.valueOf(1), "x");
        odd.put("k", "v");
        assertEquals("{\"k\":\"v\"}", ReportedOptions.toObjectText(odd));
    }

    @Test
    public void launchOptionReadsFailCodeOnlyWhenTheSdkThrows() {
        lifecycle.throwOnData = true;
        final Outcome a = ops.getLaunchOptions();
        assertEquals(Outcome.Reason.FAILED, a.reason);
        assertNull(a.result);
        assertEquals("bugsee.getLaunchOptions.failed", Outcome.code("getLaunchOptions", a.reason));
        final Outcome b = ops.getHostLaunchOptions();
        assertEquals(Outcome.Reason.FAILED, b.reason);
        assertEquals("bugsee.getHostLaunchOptions.failed", Outcome.code("getHostLaunchOptions", b.reason));
    }

    @Test
    public void getAllAttributesFailsCodeOnlyWhenTheSdkThrows() {
        lifecycle.throwOnData = true;
        final Outcome o = ops.getAllAttributes();
        assertEquals(Outcome.Reason.FAILED, o.reason);
        assertNull(o.result);
        assertEquals("bugsee.getAllAttributes.failed", Outcome.code("getAllAttributes", o.reason));
    }

    @Test
    public void clearAttributeForwardsTheNameAndRejectsABadOne() {
        final Outcome o = ops.clearAttribute("gone");
        assertTrue(o.isOk());
        assertNull(o.result);
        assertEquals("gone", lifecycle.lastName);
        lifecycle.dataCalls.clear();
        for (final Object name : BAD_NAMES) {
            assertEquals(Outcome.Reason.INVALID, ops.clearAttribute(name).reason);
        }
        assertTrue(lifecycle.dataCalls.isEmpty());
    }

    @Test
    public void clearAllAttributesCallsTheSdk() {
        assertTrue(ops.clearAllAttributes().isOk());
        assertEquals(java.util.Collections.singletonList("clearAllAttributes"), lifecycle.dataCalls);
    }

    @Test
    public void clearCallsFailCodeOnlyWhenTheSdkThrows() {
        lifecycle.throwOnData = true;
        final Outcome one = ops.clearAttribute("k");
        final Outcome all = ops.clearAllAttributes();
        assertEquals("bugsee.clearAttribute.failed", Outcome.code("clearAttribute", one.reason));
        assertEquals("bugsee.clearAllAttributes.failed", Outcome.code("clearAllAttributes", all.reason));
    }

    // ---- blackout (A34) ----

    @Test
    public void startAndEndBlackoutCallTheSdkAndResolvePlain() {
        final Outcome start = ops.startBlackout();
        assertTrue(start.isOk());
        assertNull(start.result);
        assertTrue(lifecycle.blackout);
        final Outcome end = ops.endBlackout();
        assertTrue(end.isOk());
        assertNull(end.result);
        assertFalse(lifecycle.blackout);
        assertEquals(java.util.Arrays.asList("startBlackout", "endBlackout"), lifecycle.dataCalls);
    }

    @Test
    public void isBlackoutResolvesWithTheSdkStateAsABoolean() {
        final Outcome off = ops.isBlackout();
        assertTrue(off.isOk());
        assertEquals(1, off.result.size());
        assertEquals(Boolean.FALSE, off.result.get("blackout"));
        lifecycle.blackout = true;
        assertEquals(Boolean.TRUE, ops.isBlackout().result.get("blackout"));
    }

    @Test
    public void blackoutCallsNeedNoLaunchAndTakeNoInput() {
        // The ops never ask for the SDK state or a launch: the SDK holds a blackout made before launch.
        assertTrue(ops.startBlackout().isOk());
        assertTrue(ops.isBlackout().isOk());
        assertEquals(0, lifecycle.launches);
    }

    @Test
    public void blackoutCallsFailCodeOnlyWhenTheSdkThrows() {
        lifecycle.throwOnData = true;
        final Outcome[] outs = {ops.startBlackout(), ops.endBlackout(), ops.isBlackout()};
        final String[] names = {"startBlackout", "endBlackout", "isBlackout"};
        for (int i = 0; i < outs.length; i++) {
            assertEquals(names[i], Outcome.Reason.FAILED, outs[i].reason);
            assertNull(outs[i].result);
            assertEquals("bugsee." + names[i] + ".failed", Outcome.code(names[i], outs[i].reason));
        }
    }

    // ---- view hierarchy (A41) ----

    @Test
    public void captureViewHierarchyAsksTheSdkOnceAndResolvesNothing() {
        final Outcome o = ops.captureViewHierarchy();
        assertTrue(o.isOk());
        assertNull(o.result);
        assertEquals(java.util.Collections.singletonList("captureViewHierarchy"), lifecycle.dataCalls);
    }

    @Test
    public void captureViewHierarchyFailsCodeOnlyWhenTheSdkThrows() {
        lifecycle.throwOnData = true;
        final Outcome o = ops.captureViewHierarchy();
        assertEquals(Outcome.Reason.FAILED, o.reason);
        assertNull(o.result);
        assertEquals("bugsee.captureViewHierarchy.failed", Outcome.code("captureViewHierarchy", o.reason));
    }

    // ---- report colors (A49) ----

    @Test
    public void setAppearanceSetsEachColorUnderItsSdkKeyAsPackedArgbAndSkipsNothing() {
        final Outcome o = ops.setAppearance("{\"backgroundColor\":\"#11223344\",\"textColor\":\"#aabbccff\",\"actionBarTextColor\":\"#00000000\"}");
        assertTrue(o.isOk());
        assertEquals("[]", o.result.get("json"));
        assertEquals(Integer.valueOf(0x44112233), lifecycle.reportColors.get(com.bugsee.library.contracts.appearance.ReportAppearance.BackgroundColor));
        assertEquals(Integer.valueOf(0xffaabbcc), lifecycle.reportColors.get(com.bugsee.library.contracts.appearance.ReportAppearance.TextColor));
        assertEquals(Integer.valueOf(0), lifecycle.reportColors.get(com.bugsee.library.contracts.appearance.ReportAppearance.ActionBarTextColor));
        assertEquals(3, lifecycle.reportColors.size());
    }

    @Test
    public void everyNameMapsToItsOwnSdkKey() {
        final String[][] expected = {
                {"actionBarColor", "Report::ActionBarColor"},
                {"editTextBackgroundColor", "Report::EditTextBackgroundColor"},
                {"versionColor", "Report::VersionColor"},
                {"textColor", "Report::TextColor"},
                {"hintColor", "Report::HintColor"},
                {"backgroundColor", "Report::BackgroundColor"},
                {"actionBarTextColor", "Report::ActionBarTextColor"},
                {"actionBarButtonBackgroundClickedColor", "Report::ActionBarButtonBackgroundClickedColor"},
                {"severityLabelActiveColor", "Report::SeverityLabelActiveColor"},
        };
        assertEquals(expected.length, ReportColors.NAMES.length);
        for (int i = 0; i < expected.length; i++) {
            // One name at a time, each with its own alpha: a swapped pair would land on the other key.
            lifecycle.reportColors.clear();
            assertTrue(expected[i][0], ops.setAppearance("{\"" + expected[i][0] + "\":\"#0102030" + i + "\"}").isOk());
            assertEquals(expected[i][0], java.util.Collections.singleton(expected[i][1]), lifecycle.reportColors.keySet());
            assertEquals(expected[i][0], Integer.valueOf((i << 24) | 0x010203), lifecycle.reportColors.get(expected[i][1]));
            assertEquals(expected[i][0], ReportColors.NAMES[i]);
        }
    }

    @Test
    public void setAppearanceOfAnEmptyObjectResolvesAndSetsNothing() {
        final Outcome o = ops.setAppearance("{}");
        assertTrue(o.isOk());
        assertEquals("[]", o.result.get("json"));
        assertTrue(lifecycle.dataCalls.isEmpty());
    }

    @Test
    public void setAppearanceChecksEverythingBeforeSettingAnything() {
        final Object[] bad = {
                null, 5, org.json.JSONObject.NULL, "", "[]", "\"x\"", "{", "{\"textColor\":\"#000000ff\"} x",
                "{\"nope\":\"#000000ff\"}",
                "{\"textColor\":\"#000000ff\",\"nope\":\"#000000ff\"}",
                "{\"textColor\":\"#000000ff\",\"hintColor\":\"red\"}",
                "{\"textColor\":\"#000\"}",
                "{\"textColor\":\"#000000FF\"}",
                "{\"textColor\":\"000000ff\"}",
                "{\"textColor\":\"#00000fff0\"}",
                "{\"textColor\":\"#0000\u0663fff\"}",
                "{\"textColor\":\"#00000g00\"}",
                "{\"textColor\":-1}",
                "{\"textColor\":null}",
                "{\"textColor\":true}",
                "{\"textColor\":{\"a\":1}}",
        };
        for (final Object json : bad) {
            final Outcome o = ops.setAppearance(json);
            assertEquals(String.valueOf(json), Outcome.Reason.INVALID, o.reason);
            assertNull(o.result);
            assertEquals("bugsee.setAppearance.invalid", Outcome.code("setAppearance", o.reason));
        }
        assertTrue(lifecycle.dataCalls.isEmpty());
        assertTrue(lifecycle.reportColors.isEmpty());
    }

    @Test
    public void setAppearanceNeedsNoLaunch() {
        assertTrue(ops.setAppearance("{\"textColor\":\"#000000ff\"}").isOk());
        assertEquals(0, lifecycle.launches);
    }

    @Test
    public void setAppearanceFailsCodeOnlyWhenTheSdkThrows() {
        lifecycle.throwOnData = true;
        final Outcome o = ops.setAppearance("{\"textColor\":\"#000000ff\"}");
        assertEquals(Outcome.Reason.FAILED, o.reason);
        assertNull(o.result);
        assertEquals("bugsee.setAppearance.failed", Outcome.code("setAppearance", o.reason));
    }

    @Test
    public void getAppearanceAnswersOnlyTheColorsTheSdkHoldsAsRrggbbaa() {
        final Outcome none = ops.getAppearance();
        assertTrue(none.isOk());
        assertEquals("{}", none.result.get("json"));
        lifecycle.reportColors.put("Report::BackgroundColor", Integer.valueOf(0x44112233));
        lifecycle.reportColors.put("Report::HintColor", Integer.valueOf(0xffffffff));
        lifecycle.reportColors.put("Report::VersionColor", Integer.valueOf(0));
        final org.json.JSONObject held;
        try {
            held = new org.json.JSONObject((String) ops.getAppearance().result.get("json"));
        } catch (final org.json.JSONException e) {
            throw new AssertionError(e);
        }
        assertEquals(3, held.length());
        assertEquals("#11223344", held.optString("backgroundColor"));
        assertEquals("#ffffffff", held.optString("hintColor"));
        assertEquals("#00000000", held.optString("versionColor"));
    }

    @Test
    public void aColorSetCanBeReadBack() {
        ops.setAppearance("{\"actionBarColor\":\"#80ff0001\"}");
        assertEquals("{\"actionBarColor\":\"#80ff0001\"}", ops.getAppearance().result.get("json"));
    }

    @Test
    public void getAppearanceFailsCodeOnlyWhenTheSdkThrows() {
        lifecycle.throwOnData = true;
        final Outcome o = ops.getAppearance();
        assertEquals(Outcome.Reason.FAILED, o.reason);
        assertNull(o.result);
        assertEquals("bugsee.getAppearance.failed", Outcome.code("getAppearance", o.reason));
    }

    @Test
    public void reportColorsParseAndFormatRoundTripAtTheEdges() {
        assertEquals(Integer.valueOf(0x80ff0001), ReportColors.parse("#ff000180"));
        assertEquals(Integer.valueOf(0), ReportColors.parse("#00000000"));
        assertEquals(Integer.valueOf(-1), ReportColors.parse("#ffffffff"));
        assertEquals("#ff000180", ReportColors.format(0x80ff0001));
        assertEquals("#ffffffff", ReportColors.format(-1));
        assertEquals("#00000000", ReportColors.format(0));
        assertNull(ReportColors.parse(null));
        assertNull(ReportColors.parse(Integer.valueOf(1)));
    }

    // ---- events (A29) ----

    @Test
    public void eventWithoutParametersCallsTheSdkWithNone() {
        final Object[] none = {null, org.json.JSONObject.NULL};
        for (final Object absent : none) {
            lifecycle.dataCalls.clear();
            lifecycle.lastParams = new java.util.HashMap<>();
            final Outcome o = ops.event("tap", absent);
            assertTrue(o.isOk());
            assertNull(o.result);
            assertEquals("tap", lifecycle.lastName);
            assertNull("no parameters", lifecycle.lastParams);
            assertEquals(java.util.Collections.singletonList("event"), lifecycle.dataCalls);
        }
    }

    @Test
    public void eventForwardsAFlatObjectOfScalarsWithIntegerAndDoubleKept() {
        assertTrue(ops.event("buy", "{\"s\":\"x\",\"i\":3,\"d\":1.5,\"b\":false,\"big\":9223372036854775808,\"max\":9223372036854775807}").isOk());
        assertEquals("buy", lifecycle.lastName);
        assertEquals(6, lifecycle.lastParams.size());
        assertEquals("x", lifecycle.lastParams.get("s"));
        assertEquals(Long.valueOf(3), lifecycle.lastParams.get("i"));
        assertEquals(Double.valueOf(1.5), lifecycle.lastParams.get("d"));
        assertEquals(Boolean.FALSE, lifecycle.lastParams.get("b"));
        assertEquals(Double.valueOf(9.223372036854775808E18), lifecycle.lastParams.get("big"));
        assertEquals(Long.valueOf(Long.MAX_VALUE), lifecycle.lastParams.get("max"));
        assertTrue(ops.event("empty", " { } ").isOk());
        assertTrue(lifecycle.lastParams.isEmpty());
    }

    @Test
    public void eventRejectsAnythingButNullOrAFlatObjectOfScalars() {
        final Object[] bad = {
                "null", "[]", "[1]", "5", "\"s\"", "true", "", "  ", "{", "}", "{\"a\":null}", "{\"a\":[1]}", "{\"a\":{}}",
                "{\"a\":{\"b\":1}}", "{\"a\":NaN}", "{\"a\":Infinity}", "{\"a\":-Infinity}", "{\"a\":1e999}", "{\"a\":1,}",
                "{a:1}", "{'a':1}", "{\"a\":'x'}", "{\"a\":abc}", "{\"a\" 1}", "{\"a\":1 \"b\":2}", "{\"a\":1} x",
                "{\"a\":01}", "{} {}", "{\"a\":\"unterminated}", 5, true, new Object()
        };
        for (final Object params : bad) {
            final Outcome o = ops.event("e", params);
            assertEquals(String.valueOf(params), Outcome.Reason.INVALID, o.reason);
            assertEquals("bugsee.event.invalid", Outcome.code("event", o.reason));
        }
        assertTrue(lifecycle.dataCalls.isEmpty());
    }

    @Test
    public void eventRejectsAMissingOrBadNameBeforeTouchingTheSdk() {
        for (final Object name : BAD_NAMES) {
            assertEquals(Outcome.Reason.INVALID, ops.event(name, null).reason);
            assertEquals(Outcome.Reason.INVALID, ops.event(name, "{}").reason);
        }
        assertTrue(lifecycle.dataCalls.isEmpty());
    }

    @Test
    public void eventFailsCodeOnlyWhenTheSdkThrows() {
        lifecycle.throwOnData = true;
        final Outcome o = ops.event("e", "{\"a\":1}");
        assertEquals(Outcome.Reason.FAILED, o.reason);
        assertNull(o.result);
        assertEquals("bugsee.event.failed", Outcome.code("event", o.reason));
    }

    // ---- error calls (A30, A43) ----

    private static String frame(final String function, final String file, final String line, final String column) {
        return "{\"function\":" + function + ",\"file\":" + file + ",\"line\":" + line + ",\"column\":" + column + "}";
    }

    /** The A43 document text with the given frames (raw JSON) and extra top-level document members. */
    private static String docText(final String frames, final String docExtra) {
        return "{\"name\":\"TypeError\",\"message\":\"boom\",\"frames\":[" + frames + "],\"signature\":\"0123abcd\"" + docExtra + "}";
    }

    /** The bridge payload: the document as a JSON string, plus top-level extras (domain, skipFrames). */
    private static String wrap(final String document, final String extra) {
        return "{\"document\":" + org.json.JSONObject.quote(document) + extra + "}";
    }

    private static String errJson(final String frames, final String extra) {
        return wrap(docText(frames, ""), extra);
    }

    /** A cause chain {@code levels} deep, every node without frames. */
    private static String causes(final int levels) {
        String chain = "{\"name\":\"C\",\"message\":\"c\",\"frames\":[]}";
        for (int i = 1; i < levels; i++) {
            chain = "{\"name\":\"C\",\"message\":\"c\",\"frames\":[],\"cause\":" + chain + "}";
        }
        return chain;
    }

    private static String errDoc(final String docExtra) {
        return wrap(docText("", docExtra), "");
    }

    private interface ErrorOp {
        Outcome run(BridgeOps ops, Object json);
    }

    private static final String[] ERROR_METHODS = {"logException", "logUnhandledException"};
    private static final ErrorOp[] ERROR_OPS = {BridgeOps::logException, BridgeOps::logUnhandledException};

    @Test
    public void errorCallsRejectEveryInvalidShapeBeforeTouchingTheSdk() {
        final String ok = frame("\"f\"", "\"a.js\"", "1", "2");
        final StringBuilder manyFrames = new StringBuilder();
        for (int i = 0; i < 65; i++) {
            manyFrames.append(i > 0 ? "," : "").append(ok);
        }
        final StringBuilder split = new StringBuilder();
        for (int i = 0; i < 33; i++) {
            split.append(i > 0 ? "," : "").append(ok);
        }
        final Object[] bad = {
                null, 5, true, new Object(), "", "null", "[]", "5", "\"x\"", "{", "{} x", "{}",
                // the document must be a string member of the payload
                "{\"name\":\"n\",\"message\":\"m\",\"frames\":[],\"signature\":\"s\"}",
                "{\"document\":null}", "{\"document\":5}", "{\"document\":{}}", "{\"document\":\"\"}", "{\"document\":\"[]\"}",
                "{\"document\":\"{\"}", "{\"document\":\"{} x\"}", wrap("{}", ""), wrap("null", ""), wrap("\"x\"", ""),
                wrap("{\"message\":\"m\",\"frames\":[],\"signature\":\"s\"}", ""),
                wrap("{\"name\":\"\",\"message\":\"m\",\"frames\":[],\"signature\":\"s\"}", ""),
                wrap("{\"name\":\"n\",\"frames\":[],\"signature\":\"s\"}", ""),
                wrap("{\"name\":\"n\",\"message\":\"m\",\"signature\":\"s\"}", ""),
                wrap("{\"name\":1,\"message\":\"m\",\"frames\":[],\"signature\":\"s\"}", ""),
                wrap("{\"name\":\"n\",\"message\":null,\"frames\":[],\"signature\":\"s\"}", ""),
                wrap("{\"name\":\"n\",\"message\":2,\"frames\":[],\"signature\":\"s\"}", ""),
                wrap("{\"name\":\"n\",\"message\":\"m\",\"frames\":{},\"signature\":\"s\"}", ""),
                wrap("{\"name\":\"n\",\"message\":\"m\",\"frames\":\"x\",\"signature\":\"s\"}", ""),
                wrap("{\"name\":\"n\",\"message\":\"m\",\"frames\":[1],\"signature\":\"s\"}", ""),
                wrap("{\"name\":\"n\",\"message\":\"m\",\"frames\":[null],\"signature\":\"s\"}", ""),
                wrap("{\"name\":\"n\",\"message\":\"m\",\"frames\":[[]],\"signature\":\"s\"}", ""),
                // the signature
                wrap("{\"name\":\"n\",\"message\":\"m\",\"frames\":[]}", ""),
                wrap("{\"name\":\"n\",\"message\":\"m\",\"frames\":[],\"signature\":\"\"}", ""),
                wrap("{\"name\":\"n\",\"message\":\"m\",\"frames\":[],\"signature\":1}", ""),
                wrap("{\"name\":\"n\",\"message\":\"m\",\"frames\":[],\"signature\":null}", ""),
                // frames
                errJson(frame("1", "\"a.js\"", "1", "2"), ""),
                errJson(frame("\"f\"", "1", "1", "2"), ""),
                errJson(frame("\"f\"", "null", "1", "2"), ""),
                errJson(frame("\"f\"", "\"a.js\"", "\"1\"", "2"), ""),
                errJson(frame("\"f\"", "\"a.js\"", "1.5", "2"), ""),
                errJson(frame("\"f\"", "\"a.js\"", "1", "\"2\""), ""),
                errJson(frame("\"f\"", "\"a.js\"", "1", "null"), ""),
                errJson("{\"function\":\"f\",\"file\":\"a.js\",\"line\":1}", ""),
                errJson("{\"function\":\"f\",\"line\":1,\"column\":1}", ""),
                errJson("{\"file\":\"a.js\",\"line\":1,\"column\":1}", ""),
                errJson(ok + "," + frame("\"f\"", "\"a.js\"", "true", "2"), ""),
                errJson(frame("\"f\"", "\"a.js\"", "99999999999", "2"), ""),
                errJson("{\"function\":\"f\",\"file\":\"a.js\",\"line\":1,\"column\":1,\"debug_id\":5}", ""),
                errJson("{\"function\":\"f\",\"file\":\"a.js\",\"line\":1,\"column\":1,\"debug_id\":null}", ""),
                // too many frames, alone or across the cause chain
                errJson(manyFrames.toString(), ""),
                wrap("{\"name\":\"n\",\"message\":\"m\",\"frames\":[" + split + "],\"cause\":{\"name\":\"C\",\"message\":\"c\",\"frames\":["
                        + split + "]},\"signature\":\"s\"}", ""),
                // causes
                errDoc(",\"cause\":1"), errDoc(",\"cause\":null"), errDoc(",\"cause\":\"x\""), errDoc(",\"cause\":[]"),
                errDoc(",\"cause\":{\"message\":\"c\",\"frames\":[]}"),
                errDoc(",\"cause\":{\"name\":\"C\",\"message\":\"c\"}"),
                errDoc(",\"cause\":" + causes(5)),
                // debug ids
                errDoc(",\"debug_ids\":1"), errDoc(",\"debug_ids\":null"), errDoc(",\"debug_ids\":[]"),
                errDoc(",\"debug_ids\":{\"a.js\":1}"), errDoc(",\"debug_ids\":{\"a.js\":null}"),
                // a document over the size bound
                wrap(docText("", ",\"pad\":\"" + new String(new char[BridgeOps.MAX_DOCUMENT]).replace('\0', 'x') + "\""), ""),
                // options
                errJson(ok, ",\"domain\":1"),
                errJson(ok, ",\"domain\":null"),
                errJson(ok, ",\"skipFrames\":-1"),
                errJson(ok, ",\"skipFrames\":1.5"),
                errJson(ok, ",\"skipFrames\":\"1\""),
                errJson(ok, ",\"skipFrames\":null"),
                errJson(ok, ",\"skipFrames\":99999999999"),
        };
        for (int m = 0; m < ERROR_OPS.length; m++) {
            for (final Object json : bad) {
                final Outcome o = ERROR_OPS[m].run(ops, json);
                assertEquals(ERROR_METHODS[m] + " " + json, Outcome.Reason.INVALID, o.reason);
                assertEquals("bugsee." + ERROR_METHODS[m] + ".invalid", Outcome.code(ERROR_METHODS[m], o.reason));
            }
        }
        assertTrue(lifecycle.errorCalls.isEmpty());
    }

    @Test
    public void aDocumentAtEveryBoundIsAccepted() {
        final String ok = frame("\"f\"", "\"a.js\"", "1", "2");
        final StringBuilder frames = new StringBuilder();
        for (int i = 0; i < 64; i++) {
            frames.append(i > 0 ? "," : "").append(ok);
        }
        assertTrue(ops.logException(errJson(frames.toString(), "")).isOk());
        // four causes below the root
        assertTrue(ops.logUnhandledException(errDoc(",\"cause\":" + causes(4))).isOk());
        // debug ids, a frame debug_id, a minimal frame, a negative position
        assertTrue(ops.logException(wrap(docText("{\"function\":\"\",\"file\":\"\",\"line\":0,\"column\":-1,\"debug_id\":\"d\"}",
                ",\"debug_ids\":{\"a.js\":\"d\"}"), "")).isOk());
        // the longest accepted document
        final int pad = BridgeOps.MAX_DOCUMENT - docText("", ",\"pad\":\"\"").length();
        assertTrue(ops.logException(wrap(docText("", ",\"pad\":\"" + new String(new char[pad]).replace('\0', 'x') + "\""), "")).isOk());
        assertEquals(4, lifecycle.errorCalls.size());
    }

    @Test
    public void theDocumentIsForwardedVerbatimUnderTheMarkerClass() throws Exception {
        final String document = docText(frame("\"doWork\"", "\"https://x.test/static/js/app.js\"", "12", "7") + ","
                + frame("\"\"", "\"main.js\"", "3", "0"), ",\"cause\":{\"name\":\"C\",\"message\":\"\\u00e9 \\ud83d\\ude00\",\"frames\":[]},\"debug_ids\":{}");
        final Outcome o = ops.logException(wrap(document, ""));
        assertTrue(o.isOk());
        assertNull(o.result);
        assertEquals(java.util.Arrays.asList("logException"), lifecycle.errorCalls);
        final Throwable t = lifecycle.thrown.get(0);
        assertEquals("com.bugsee.capacitor.CapacitorWebException", t.getClass().getName());
        assertEquals(document, t.getMessage());
        assertNull(t.getCause());
        assertEquals(0, t.getStackTrace().length);
    }

    @Test
    public void theMarkerClassNameIsStable() {
        // The backend will route on this name and consumer-rules.pro keeps it; the cross test pins the rule text.
        assertEquals("CapacitorWebException", CapacitorWebException.class.getSimpleName());
        assertEquals("com.bugsee.capacitor", CapacitorWebException.class.getPackage().getName());
        assertNull(CapacitorWebException.class.getEnclosingClass());
    }

    /** The largest skipFrames the facade sends (999999999) is accepted as is, as on iOS; a larger one never reaches native. */
    @Test
    public void theLargestSkipFramesTheFacadeSendsIsPassedOn() {
        ops.logException(errJson(frame("\"f\"", "\"a.js\"", "1", "1"), ",\"skipFrames\":999999999"));
        assertEquals("logException3", lifecycle.errorCalls.get(0));
        assertEquals(999999999, lifecycle.lastSkip);
    }

    @Test
    public void logExceptionPicksTheOverloadByWhatWasGiven() {
        final String f = frame("\"f\"", "\"a.js\"", "1", "1");
        ops.logException(errJson(f, ""));
        assertEquals("logException", lifecycle.errorCalls.get(0));
        ops.logException(errJson(f, ",\"domain\":\"Net\""));
        assertEquals("logException3", lifecycle.errorCalls.get(1));
        assertEquals("Net", lifecycle.lastDomain);
        assertEquals(0, lifecycle.lastSkip);
        ops.logException(errJson(f, ",\"skipFrames\":3"));
        assertEquals("logException3", lifecycle.errorCalls.get(2));
        assertNull(lifecycle.lastDomain);
        assertEquals(3, lifecycle.lastSkip);
        ops.logException(errJson(f, ",\"skipFrames\":0,\"domain\":\"D\""));
        assertEquals("logException3", lifecycle.errorCalls.get(3));
        assertEquals("D", lifecycle.lastDomain);
        assertEquals(0, lifecycle.lastSkip);
        assertEquals(4, lifecycle.errorCalls.size());
    }

    @Test
    public void logUnhandledExceptionCallsTheUnhandledVariantWithTheSameDocument() {
        final String document = docText(frame("\"f\"", "\"a.js\"", "9", "1"), "");
        final Outcome o = ops.logUnhandledException(wrap(document, ",\"domain\":\"D\",\"skipFrames\":2"));
        assertTrue(o.isOk());
        assertEquals(java.util.Arrays.asList("logUnhandledException"), lifecycle.errorCalls);
        assertEquals(document, lifecycle.thrown.get(0).getMessage());
        assertEquals("com.bugsee.capacitor.CapacitorWebException", lifecycle.thrown.get(0).getClass().getName());
    }

    @Test
    public void theSharedFixtureReachesTheSdkAsExactlyThatDocument() throws Exception {
        final org.json.JSONObject fixture = new org.json.JSONObject(TestSupport.read(new java.io.File(TestSupport.pluginDir(),
                "../../tests/fixtures/capacitor-web-exception.expected.json")));
        final String[] kinds = {"handled", "unhandled"};
        for (int m = 0; m < kinds.length; m++) {
            final org.json.JSONObject entry = fixture.getJSONObject(kinds[m]);
            assertTrue(ERROR_OPS[m].run(ops, entry.getString("payload")).isOk());
            assertEquals(entry.getString("document"), lifecycle.thrown.get(m).getMessage());
            assertEquals("com.bugsee.capacitor.CapacitorWebException", lifecycle.thrown.get(m).getClass().getName());
        }
        assertEquals("logException3", lifecycle.errorCalls.get(0));
        assertEquals("playground", lifecycle.lastDomain);
        assertEquals(1, lifecycle.lastSkip);
        assertEquals("logUnhandledException", lifecycle.errorCalls.get(1));
    }

    @Test
    public void errorCallsFailCodeOnlyWhenTheSdkThrows() {
        lifecycle.throwOnError = true;
        for (int m = 0; m < ERROR_OPS.length; m++) {
            final Outcome o = ERROR_OPS[m].run(ops, errJson("", ""));
            assertEquals(Outcome.Reason.FAILED, o.reason);
            assertNull(o.result);
            assertEquals("bugsee." + ERROR_METHODS[m] + ".failed", Outcome.code(ERROR_METHODS[m], o.reason));
        }
        assertEquals(Outcome.Reason.FAILED, ops.logException(errJson("", ",\"domain\":\"D\"")).reason);
    }

    @Test
    public void testNativeCrashResolvesAndHandsTheSdkCallToTheUncaughtExecutor() {
        final Outcome o = ops.testNativeCrash();
        assertTrue(o.isOk());
        assertNull(o.result);
        assertTrue("the SDK is not called on the plugin thread", lifecycle.errorCalls.isEmpty());
        assertEquals(1, posted.size());
        posted.get(0).run();
        assertEquals(java.util.Arrays.asList("testCrash"), lifecycle.errorCalls);
    }

    @Test
    public void testNativeCrashIsNotSwallowed_theSdkThrowEscapesThePostedTask() {
        lifecycle.throwOnError = true;
        assertTrue(ops.testNativeCrash().isOk());
        assertEquals(1, posted.size());
        try {
            posted.get(0).run();
            org.junit.Assert.fail("the SDK's test crash must escape to the thread's uncaught handler");
        } catch (final IllegalStateException expected) {
            assertEquals(java.util.Arrays.asList("testCrash"), lifecycle.errorCalls);
        }
    }

    @Test
    public void testNativeCrashFailsCodeOnlyWhenItCannotBeScheduled() {
        final BridgeOps refusing = new BridgeOps(runtime, new ChannelBridge(runtime.registry, () -> null), lifecycle, task -> {
            throw new java.util.concurrent.RejectedExecutionException("secret native text");
        });
        final Outcome o = refusing.testNativeCrash();
        assertEquals(Outcome.Reason.FAILED, o.reason);
        assertNull(o.result);
        assertTrue(lifecycle.errorCalls.isEmpty());
    }

    // ---- report calls (A31) ----

    private Outcome upload(final Object summary, final Object description, final Object severity, final Object labels,
            final Object video) {
        return ops.upload(summary, description, severity, labels, video);
    }

    private Outcome dialog(final Object summary, final Object description, final Object severity, final Object labels) {
        final List<Outcome> out = new ArrayList<>();
        final int before = posted.size();
        ops.showReportDialog(summary, description, severity, labels, out::add);
        if (posted.size() > before) {
            assertTrue("the SDK is not called before the main task runs", out.isEmpty());
            posted.get(posted.size() - 1).run();
        }
        assertEquals("the dialog answers exactly once", 1, out.size());
        return out.get(0);
    }

    @Test
    public void uploadPassesTheFieldsToTheSdkOnTheCallingThread() {
        assertTrue(upload("sum", "desc", 3, "[\"a\",\"b\"]", true).isOk());
        assertEquals("sum", lifecycle.lastSummary);
        assertEquals("desc", lifecycle.lastDescription);
        assertEquals(com.bugsee.library.contracts.options.IssueSeverity.High, lifecycle.lastSeverity);
        assertEquals(java.util.Arrays.asList("a", "b"), lifecycle.lastLabels);
        assertEquals(Boolean.TRUE, lifecycle.lastVideo);
        assertTrue("upload is not posted anywhere", posted.isEmpty());
    }

    @Test
    public void uploadMapsEverySeverityByValueAndDefaultsToNull() {
        final com.bugsee.library.contracts.options.IssueSeverity[] expected = {
                com.bugsee.library.contracts.options.IssueSeverity.VeryLow, com.bugsee.library.contracts.options.IssueSeverity.Medium,
                com.bugsee.library.contracts.options.IssueSeverity.High, com.bugsee.library.contracts.options.IssueSeverity.Critical,
                com.bugsee.library.contracts.options.IssueSeverity.Blocker};
        for (int level = 1; level <= 5; level++) {
            assertTrue(upload("s", "d", level, null, true).isOk());
            assertEquals(expected[level - 1], lifecycle.lastSeverity);
        }
        assertTrue(upload("", "", org.json.JSONObject.NULL, org.json.JSONObject.NULL, false).isOk());
        assertNull(lifecycle.lastSeverity);
        assertNull(lifecycle.lastLabels);
        assertEquals(Boolean.FALSE, lifecycle.lastVideo);
        assertEquals("", lifecycle.lastSummary);
    }

    @Test
    public void uploadAcceptsAnEmptyLabelList() {
        assertTrue(upload("s", "d", null, "[]", true).isOk());
        assertTrue(lifecycle.lastLabels.isEmpty());
    }

    @Test
    public void uploadRejectsEveryMalformedFieldInvalidAndNeverCallsTheSdk() {
        final Object[][] bad = {
                {null, "d", null, null, true},
                {"s", null, null, null, true},
                {5, "d", null, null, true},
                {"s", "d", 0, null, true},
                {"s", "d", 6, null, true},
                {"s", "d", 2.5, null, true},
                {"s", "d", "3", null, true},
                {"s", "d", true, null, true},
                {"s", "d", null, "not json", true},
                {"s", "d", null, "{\"a\":1}", true},
                {"s", "d", null, "[1]", true},
                {"s", "d", null, "[\"a\"] x", true},
                {"s", "d", null, "[abc]", true},
                {"s", "d", null, "['a']", true},
                {"s", "d", null, "[\"a\",]", true},
                {"s", "d", null, 7, true},
                {"s", "d", null, null, null},
                {"s", "d", null, null, "true"},
                {"s", "d", null, null, 1},
        };
        for (final Object[] a : bad) {
            final Outcome o = upload(a[0], a[1], a[2], a[3], a[4]);
            assertEquals(java.util.Arrays.toString(a), Outcome.Reason.INVALID, o.reason);
            assertEquals("bugsee.upload.invalid", Outcome.code("upload", o.reason));
        }
        assertTrue(lifecycle.reportCalls.isEmpty());
    }

    @Test
    public void uploadFailsCodeOnlyWhenTheSdkThrows() {
        lifecycle.throwOnReport = true;
        final Outcome o = upload("s", "d", 1, null, true);
        assertEquals(Outcome.Reason.FAILED, o.reason);
        assertNull(o.result);
        assertEquals(1, lifecycle.reportCalls.size());
    }

    // ---- notifications (A38) ----

    @Test
    public void notifyPassesEveryFieldToTheSdkOnTheCallingThreadAndKeepsTheRowOrder() {
        assertTrue(ops.notify("title", "body", 4, "{\"zed\":\"1\",\"alpha\":\"2\",\"mid\":\"\"}", true).isOk());
        assertEquals("title", lifecycle.lastTitle);
        assertEquals("body", lifecycle.lastBody);
        assertEquals(com.bugsee.library.contracts.options.IssueSeverity.Critical, lifecycle.lastSeverity);
        assertEquals(java.util.Arrays.asList("zed", "alpha", "mid"), new ArrayList<>(lifecycle.lastFields.keySet()));
        assertEquals("", lifecycle.lastFields.get("mid"));
        assertEquals(Boolean.TRUE, lifecycle.lastUrgent);
        assertTrue("notify is not posted anywhere", posted.isEmpty());
    }

    @Test
    public void notifyNullsAndJsonNullsAreTheSdkDefaults() {
        assertTrue(ops.notify("t", null, null, null, false).isOk());
        assertNull(lifecycle.lastBody);
        assertNull(lifecycle.lastSeverity);
        assertNull(lifecycle.lastFields);
        assertEquals(Boolean.FALSE, lifecycle.lastUrgent);
        assertTrue(ops.notify(" ", org.json.JSONObject.NULL, org.json.JSONObject.NULL, org.json.JSONObject.NULL, false).isOk());
        assertNull(lifecycle.lastBody);
        assertNull(lifecycle.lastSeverity);
        assertNull(lifecycle.lastFields);
        assertEquals(" ", lifecycle.lastTitle);
    }

    @Test
    public void notifyAcceptsAnEmptyBodyAndAnEmptyFieldMapAndEverySeverity() {
        assertTrue(ops.notify("t", "", 1, "{}", false).isOk());
        assertEquals("", lifecycle.lastBody);
        assertTrue(lifecycle.lastFields.isEmpty());
        assertEquals(com.bugsee.library.contracts.options.IssueSeverity.VeryLow, lifecycle.lastSeverity);
        assertTrue(ops.notify("t", null, 5, null, false).isOk());
        assertEquals(com.bugsee.library.contracts.options.IssueSeverity.Blocker, lifecycle.lastSeverity);
    }

    @Test
    public void notifyRejectsEveryMalformedFieldInvalidAndNeverCallsTheSdk() {
        final Object[][] bad = {
                {null, null, null, null, false},
                {"", null, null, null, false},
                {5, null, null, null, false},
                {"t", 3, null, null, false},
                {"t", true, null, null, false},
                {"t", null, 0, null, false},
                {"t", null, 6, null, false},
                {"t", null, 2.5, null, false},
                {"t", null, "3", null, false},
                {"t", null, true, null, false},
                {"t", null, null, "not json", false},
                {"t", null, null, "[\"a\"]", false},
                {"t", null, null, "{\"a\":1}", false},
                {"t", null, null, "{\"a\":null}", false},
                {"t", null, null, "{\"a\":true}", false},
                {"t", null, null, "{\"a\":{}}", false},
                {"t", null, null, "{\"a\":\"b\"} x", false},
                {"t", null, null, 7, false},
                {"t", null, null, null, null},
                {"t", null, null, null, "true"},
                {"t", null, null, null, 1},
        };
        for (final Object[] a : bad) {
            final Outcome o = ops.notify(a[0], a[1], a[2], a[3], a[4]);
            assertEquals(java.util.Arrays.toString(a), Outcome.Reason.INVALID, o.reason);
            assertEquals("bugsee.notify.invalid", Outcome.code("notify", o.reason));
        }
        assertTrue(lifecycle.reportCalls.isEmpty());
    }

    @Test
    public void notifyFailsCodeOnlyWhenTheSdkThrows() {
        lifecycle.throwOnReport = true;
        final Outcome o = ops.notify("t", null, null, null, false);
        assertEquals(Outcome.Reason.FAILED, o.reason);
        assertNull(o.result);
        assertEquals(1, lifecycle.reportCalls.size());
    }

    @Test
    public void showReportDialogIsPostedToTheMainExecutorAndAnswersAfterTheSdkCall() {
        final Outcome o = dialog("s", "d", 5, "[\"x\"]");
        assertTrue(o.isOk());
        assertEquals(java.util.Collections.singletonList("showReportDialog"), lifecycle.reportCalls);
        assertEquals("s", lifecycle.lastSummary);
        assertEquals("d", lifecycle.lastDescription);
        assertEquals(com.bugsee.library.contracts.options.IssueSeverity.Blocker, lifecycle.lastSeverity);
        assertEquals(java.util.Collections.singletonList("x"), lifecycle.lastLabels);
    }

    @Test
    public void showReportDialogNullFieldsStayNullAndAnEmptyStringStaysEmpty() {
        assertTrue(dialog(org.json.JSONObject.NULL, null, org.json.JSONObject.NULL, null).isOk());
        assertNull(lifecycle.lastSummary);
        assertNull(lifecycle.lastDescription);
        assertNull(lifecycle.lastSeverity);
        assertNull(lifecycle.lastLabels);
        assertTrue(dialog("", "", null, null).isOk());
        assertEquals("", lifecycle.lastSummary);
        assertEquals("", lifecycle.lastDescription);
    }

    @Test
    public void showReportDialogRejectsInvalidFieldsWithoutPostingAnything() {
        final Object[][] bad = {{5, null, null, null}, {null, 5, null, null}, {null, null, 0, null}, {null, null, 6, null},
                {null, null, "2", null}, {null, null, null, "[1]"}, {null, null, null, "nope"}};
        for (final Object[] a : bad) {
            final Outcome o = dialog(a[0], a[1], a[2], a[3]);
            assertEquals(java.util.Arrays.toString(a), Outcome.Reason.INVALID, o.reason);
        }
        assertTrue(posted.isEmpty());
        assertTrue(lifecycle.reportCalls.isEmpty());
    }

    @Test
    public void showReportDialogFailsCodeOnlyWhenTheSdkThrowsOrTheTaskCannotBePosted() {
        lifecycle.throwOnReport = true;
        assertEquals(Outcome.Reason.FAILED, dialog("s", "d", null, null).reason);
        final BridgeOps refusing = new BridgeOps(runtime, new ChannelBridge(runtime.registry, () -> null), lifecycle, task -> {
            throw new java.util.concurrent.RejectedExecutionException("secret native text");
        });
        final List<Outcome> out = new ArrayList<>();
        refusing.showReportDialog("s", "d", null, null, out::add);
        assertEquals(1, out.size());
        assertEquals(Outcome.Reason.FAILED, out.get(0).reason);
        assertEquals("only the first, throwing, call reached the SDK", 1, lifecycle.reportCalls.size());
    }

    @Test
    public void theVideoOptionIsOnlyBuiltWhenTheVideoIsLeftOut() {
        assertNull(BridgeOps.uploadOptions(true));
        final Map<String, Object> options = BridgeOps.uploadOptions(false);
        assertEquals(1, options.size());
        assertEquals(Boolean.FALSE, options.get(com.bugsee.library.contracts.options.ReportOptions.VideoIncluded));
    }
}
