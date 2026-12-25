package com.bugsee.capacitor;

import com.bugsee.capacitor.TestSupport.FakeEnv;
import com.bugsee.capacitor.TestSupport.FakeSdk;
import com.bugsee.library.contracts.exchange.Breadcrumb;
import com.bugsee.library.contracts.exchange.BugseeExchangeFactory;

import com.getcapacitor.BridgeWebViewClient;

import org.junit.Before;
import org.junit.Test;

import java.io.Serializable;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** The Capacitor glue, driven without Capacitor: field names, event names, codes, page hooks. */
public class BridgeGlueTest {
    private static final class FakeCall implements BridgeGlue.Call {
        final Map<String, Object> data = new HashMap<>();
        final List<String> rejects = new ArrayList<>();
        final Map<String, Object> resolved = new HashMap<>();
        int resolves;
        int resolveWiths;
        /** Counted down by whichever answer arrives (lane tests answer from another thread). */
        final java.util.concurrent.CountDownLatch answered = new java.util.concurrent.CountDownLatch(1);
        /** Answers that throw before delivering (a broken bridge): the first N of them. */
        volatile int throwOnAnswers;

        private void maybeThrow() {
            if (throwOnAnswers > 0) {
                throwOnAnswers--;
                throw new IllegalStateException("secret native text");
            }
        }

        FakeCall with(final String key, final Object value) {
            data.put(key, value);
            return this;
        }

        @Override
        public Object opt(final String key) {
            return data.get(key);
        }

        @Override
        public void resolve() {
            maybeThrow();
            resolves++;
            answered.countDown();
        }

        @Override
        public void resolveWith(final Map<String, Object> result) {
            resolveWiths++;
            resolved.putAll(result);
            answered.countDown();
        }

        @Override
        public void rejectCode(final String code) {
            maybeThrow();
            rejects.add(code);
            answered.countDown();
        }
    }

    private static final class FakeHost implements BridgeGlue.Host {
        final List<String> events = new ArrayList<>();
        final List<Map<String, Object>> payloads = new ArrayList<>();
        final java.util.Set<String> listeners = new java.util.HashSet<>();

        @Override
        public void notifyListeners(final String event, final Map<String, Object> payload) {
            events.add(event);
            payloads.add(payload);
        }

        @Override
        public boolean hasListeners(final String event) {
            return listeners.contains(event);
        }

    }

    private FakeSdk sdk;
    private FakeEnv env;
    private WrapperRuntime runtime;
    private FakeHost host;
    private BridgeGlue glue;
    private BugseeExchangeFactory factory;
    private final List<String> launched = new ArrayList<>();
    private final List<String> dataCalls = new ArrayList<>();
    private String userId;
    private Object attributeValue;
    private Map<String, Object> allAttributes = new HashMap<>();
    private Map<String, Object> launchOptions = new HashMap<>();
    private Map<String, Object> hostLaunchOptions = new HashMap<>();
    private boolean throwOnData;
    private boolean blackout;

    private void data(final String call) {
        dataCalls.add(call);
        if (throwOnData) {
            throw new IllegalStateException("secret native text");
        }
    }

    private BridgeOps glueOps;
    private final List<String> errorCalls = java.util.Collections.synchronizedList(new ArrayList<>());
    /** While set, a handled SDK call blocks until it is released (the SDK files a report on the caller's thread). */
    private volatile java.util.concurrent.CountDownLatch holdHandled;
    private final java.util.concurrent.CountDownLatch handledEntered = new java.util.concurrent.CountDownLatch(1);
    private final List<Runnable> posted = new ArrayList<>();

    private final List<String> reportCalls = new ArrayList<>();

    private void report(final String call) {
        reportCalls.add(call);
        if (throwOnData) {
            throw new IllegalStateException("secret native text");
        }
    }

    private void error(final String call) {
        final java.util.concurrent.CountDownLatch hold = holdHandled;
        if (hold != null && call.startsWith("logException:")) {
            handledEntered.countDown();
            try {
                hold.await();
            } catch (final InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        errorCalls.add(call);
        if (throwOnData) {
            throw new IllegalStateException("secret native text");
        }
    }

    private final List<java.util.concurrent.ExecutorService> testLanes = new ArrayList<>();

    /** A lane of the production kind that the test ends (its core thread would otherwise outlive the test). */
    private java.util.concurrent.ExecutorService testLane(final String name, final int capacity) {
        final java.util.concurrent.ExecutorService lane = (java.util.concurrent.ExecutorService) ExceptionLanes.lane(name, capacity);
        testLanes.add(lane);
        return lane;
    }

    @org.junit.After
    public void closeLanes() {
        glueOps.closeErrorLanes();
        if (holdHandled != null) {
            holdHandled.countDown(); // a test that failed while the SDK was held must not park its lane thread
        }
        for (final java.util.concurrent.ExecutorService lane : testLanes) {
            lane.shutdownNow();
        }
    }

    @Before
    public void setUp() {
        sdk = new FakeSdk();
        env = new FakeEnv();
        runtime = TestSupport.runtime(env, sdk);
        factory = mock(BugseeExchangeFactory.class);
        when(factory.currentTimestamp()).thenReturn(900L);
        host = new FakeHost();
        final BridgeOps ops = glueOps = new BridgeOps(runtime, new ChannelBridge(runtime.registry, () -> factory), new BridgeOps.SdkPort() {
            @Override
            public void launch(final android.content.Context c, final String token, final Map<String, Serializable> o,
                               final com.bugsee.library.contracts.common.Callback1<Boolean> done) {
                launched.add(token + "|" + o.keySet());
                done.run(true);
            }

            @Override
            public void stop(final Runnable done) {
                done.run();
            }

            @Override
            public void deleteCollectedData(final boolean intermediate, final boolean bundles,
                                            final com.bugsee.library.contracts.common.Callback1<Boolean> done) {
                done.run(Boolean.TRUE);
            }

            @Override
            public void setUserIdentifier(final String identifier) {
                data("setUserIdentifier:" + identifier);
            }

            @Override
            public String getUserIdentifier() {
                data("getUserIdentifier");
                return userId;
            }

            @Override
            public void clearUserIdentifier() {
                data("clearUserIdentifier");
            }

            @Override
            public void setAttribute(final String name, final java.io.Serializable value) {
                data("setAttribute:" + name + "=" + value + ":" + value.getClass().getSimpleName());
            }

            @Override
            public Object getAttribute(final String name) {
                data("getAttribute:" + name);
                return attributeValue;
            }

            @Override
            public Map<String, ?> getAllAttributes() {
                data("getAllAttributes");
                return allAttributes;
            }

            @Override
            public Map<String, ?> getLaunchOptions() {
                data("getLaunchOptions");
                return launchOptions;
            }

            @Override
            public Map<String, ?> getHostLaunchOptions() {
                data("getHostLaunchOptions");
                return hostLaunchOptions;
            }

            @Override
            public void clearAttribute(final String name) {
                data("clearAttribute:" + name);
            }

            @Override
            public void clearAllAttributes() {
                data("clearAllAttributes");
            }

            @Override
            public void event(final String name, final HashMap<String, Object> params) {
                data("event:" + name + ":" + params);
            }

            @Override
            public void trace(final String name, final Object value) {
                data("trace:" + name + "=" + value);
            }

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

            @Override
            public void setReportColor(final String key, final int argb) {
                data("setReportColor:" + key + "=" + argb);
            }

            @Override
            public Integer getReportColor(final String key) {
                data("getReportColor:" + key);
                return key.equals("Report::TextColor") ? Integer.valueOf(0xff112233) : null;
            }

            @Override
            public void logException(final Throwable t) {
                error("logException:" + t.getMessage());
            }

            @Override
            public void logException(final Throwable t, final String domain, final int skipFrames) {
                error("logException:" + t.getMessage() + ":" + domain + ":" + skipFrames);
            }

            @Override
            public void logUnhandledException(final Throwable t) {
                error("logUnhandledException:" + t.getMessage());
            }

            @Override
            public void testCrash() {
                error("testCrash");
            }

            @Override
            public void upload(final String summary, final String description,
                               final com.bugsee.library.contracts.options.IssueSeverity severity, final List<String> labels,
                               final boolean videoIncluded) {
                report("upload:" + summary + "|" + description + "|" + severity + "|" + labels + "|" + videoIncluded);
            }

            @Override
            public void showReportDialog(final String summary, final String description,
                                         final com.bugsee.library.contracts.options.IssueSeverity severity,
                                         final ArrayList<String> labels) {
                report("showReportDialog:" + summary + "|" + description + "|" + severity + "|" + labels);
            }

            @Override
            public void notify(final String title, final String body, final com.bugsee.library.contracts.options.IssueSeverity severity,
                               final java.util.Map<String, String> fields, final boolean urgent) {
                report("notify:" + title + "|" + body + "|" + severity + "|" + fields + "|" + urgent);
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

        }, (java.util.concurrent.Executor) posted::add);
        ops.useErrorLanes(Runnable::run, Runnable::run);
        glue = new BridgeGlue(runtime, ops, host);
        glue.onLoad();
        runtime.registry.register(WrapperIdentity.initial());
    }

    @Test
    public void emitsOnTheContractEventNamesWithTheContractFields() {
        glue.emitLifecycle("Launched", "{\"a\":1}", 4L);
        glue.emitDataRequest("d1", "vh", 1_760_000_000_123L, new DataRequestBroker.Placement(3, 7, 1.0, 2.75, 0.005, 0));
        assertEquals(java.util.Arrays.asList("lifecycle", "dataRequest"), host.events);
        assertEquals("Launched", host.payloads.get(0).get("name"));
        assertEquals("{\"a\":1}", host.payloads.get(0).get("data"));
        assertEquals(4L, host.payloads.get(0).get("run"));
        assertEquals(3, host.payloads.get(0).size());
        assertEquals("d1", host.payloads.get(1).get("id"));
        assertEquals("vh", host.payloads.get(1).get("type"));
        // A41: the native wall clock at request time and where the web view sits, as flat numbers.
        assertEquals(1_760_000_000_123L, host.payloads.get(1).get("emittedAt"));
        assertEquals(3, host.payloads.get(1).get("originX"));
        assertEquals(7, host.payloads.get(1).get("originY"));
        assertEquals(1.0, host.payloads.get(1).get("unit"));
        assertEquals(2.75, host.payloads.get(1).get("density"));
        assertEquals(0.005, host.payloads.get(1).get("tolerance"));
        assertEquals(0, host.payloads.get(1).get("decimals"));
        assertEquals(9, host.payloads.get(1).size());
    }

    @Test
    public void aDataRequestReachesJsOnlyWhenADataRequestListenerExists() {
        final List<String> answers = new ArrayList<>();
        sdk.wrappers.get(0).requestData("vh", answers::add);
        assertEquals("no listener: answered null at once", java.util.Collections.singletonList(null), answers);
        assertTrue(host.events.isEmpty());

        host.listeners.add("dataRequest");
        sdk.wrappers.get(0).requestData("vh", answers::add);
        assertEquals(java.util.Collections.singletonList("dataRequest"), host.events);
        assertEquals(1, answers.size());
        final String id = (String) host.payloads.get(0).get("id");

        final FakeCall reply = new FakeCall().with("id", id).with("hasPayload", true).with("payload", "{\"t\":1}");
        glue.dataReply(reply);
        assertEquals(1, reply.resolves);
        assertEquals(2, answers.size());
        assertEquals("{\"t\":1}", answers.get(1));
    }

    @Test
    public void dataReplyReadsTheHasPayloadField() {
        host.listeners.add("dataRequest");
        final List<String> answers = new ArrayList<>();
        sdk.wrappers.get(0).requestData("vh", answers::add);
        final String id = (String) host.payloads.get(0).get("id");
        glue.dataReply(new FakeCall().with("id", id).with("hasPayload", false).with("payload", "ignored"));
        assertEquals(1, answers.size());
        assertNull(answers.get(0));
    }

    @Test
    public void rejectsCarryOnlyTheCode() {
        final FakeCall call = new FakeCall().with("id", "x"); // hasPayload missing
        glue.dataReply(call);
        assertEquals(java.util.Collections.singletonList("bugsee.dataReply.invalid"), call.rejects);
        assertEquals(0, call.resolves);
        final FakeCall launch = new FakeCall();
        glue.launch(null, launch);
        assertEquals(java.util.Collections.singletonList("bugsee.launch.invalid"), launch.rejects);
    }

    @Test
    public void deleteCollectedDataReadsBothFlagsAndAnswersOnce() {
        final FakeCall ok = new FakeCall().with("includingIntermediate", true).with("includingBundles", false);
        glue.deleteCollectedDataOnDevice(ok);
        assertEquals(1, ok.resolves);
        final FakeCall bad = new FakeCall().with("includingIntermediate", "yes");
        glue.deleteCollectedDataOnDevice(bad);
        assertEquals(0, bad.resolves);
        assertEquals(java.util.Collections.singletonList("bugsee.deleteCollectedData.invalid"), bad.rejects);
    }

    @Test
    public void launchReadsTokenAndOptionsJson() {
        glueOps.endpointSource = c -> null;
        final FakeCall call = new FakeCall().with("token", "TOK")
                .with("optionsJson", "{\"com.bugsee.option.capture.crash-signals\":3}");
        glue.launch(mock(android.content.Context.class), call);
        assertEquals(1, call.resolves);
        assertEquals(java.util.Collections.singletonList("TOK|[com.bugsee.option.capture.crash-signals]"), launched);
        final FakeCall stop = new FakeCall();
        glue.stop(stop);
        assertEquals(1, stop.resolves);
    }

    @Test
    public void channelBreadcrumbIgnoresTheRequiresFilteringField() {
        final Breadcrumb crumb = mock(Breadcrumb.class);
        when(factory.createBreadcrumb(anyLong(), any(), any(), any(), any(), any())).thenReturn(crumb);
        final FakeCall call = new FakeCall()
                .with("json", "{\"category\":\"c\",\"message\":\"m\",\"type\":\"t\",\"level\":\"error\"}")
                .with("requiresFiltering", false);
        glue.channelBreadcrumb(call);
        assertEquals(1, call.resolves);
        verify(sdk.lastChannel()).addBreadcrumb(crumb, true);
    }

    @Test
    public void channelFieldNames() {
        final FakeCall log = new FakeCall().with("tag", "t").with("message", "hello").with("level", 3).with("source", 98)
                .with("timestamp", -1);
        glue.channelLog(log);
        assertEquals(1, log.resolves);
        verify(sdk.lastChannel()).log(eq("t"), eq("hello"), any(), any(), anyLong());
        when(sdk.lastChannel().currentTimeMillis()).thenReturn(55L);
        final FakeCall now = new FakeCall();
        glue.channelNow(now);
        assertEquals(55L, now.resolved.get("ms"));
        final FakeCall net = new FakeCall().with("json", "{\"stage\":\"before\"}");
        glue.channelNetworkEvent(net);
        assertEquals("the factory returned null for the event", java.util.Collections.singletonList("bugsee.channelNetworkEvent.unavailable"), net.rejects);
    }

    private static <T> T eq(final T v) {
        return org.mockito.ArgumentMatchers.eq(v);
    }

    @Test
    public void publishAndReleaseReadTheContractFields() {
        final FakeCall publish = new FakeCall().with("json", "{\"surface\":\"main\",\"page\":1,\"dpr\":1,\"viewportScale\":1,\"rects\":[[0,0,5,5]]}");
        glue.publishSecureRectangles(publish);
        assertEquals(1, publish.resolves);
        assertEquals(1, runtime.secure.serve(0)[1]);
        final FakeCall release = new FakeCall().with("surface", "main");
        glue.releaseSecureSurface(release);
        assertEquals(1, release.resolves);
        final int[] served = runtime.secure.serve(0);
        assertEquals(1, served[1]);
        assertTrue("main is unknown after release: a display-bounds rectangle, not the published 5x5 set", served[4] > 5 || served[5] > 5);
        final FakeCall ready = new FakeCall();
        glue.wrapperReady(ready);
        assertEquals(1, ready.resolves);
        verify(sdk.lastChannel()).onWrapperReady();
        final FakeCall info = new FakeCall().with("json", "{\"build\":\"7\"}");
        glue.setWrapperInfo(info);
        assertEquals(1, info.resolves);
        assertEquals("7", sdk.wrappers.get(1).getWrapperBuild());
    }

    @Test
    public void getStatusReturnsTheNativeTransition() {
        final FakeCall before = new FakeCall();
        glue.getStatus(before);
        assertEquals("unknown", before.resolved.get("status"));
        sdk.wrappers.get(0).onLifecycleEvent("com.bugsee.lifecycle.Launched", null);
        final FakeCall after = new FakeCall();
        glue.getStatus(after);
        assertEquals("launched", after.resolved.get("status"));
        assertEquals(0L, before.resolved.get("run"));
        sdk.wrappers.get(0).onLifecycleEvent("com.bugsee.lifecycle.Launching", null);
        final FakeCall launching = new FakeCall();
        glue.getStatus(launching);
        assertEquals(1L, launching.resolved.get("run"));
    }

    @Test
    public void onlyALifecycleListenerDrainsTheBuffer() {
        sdk.wrappers.get(0).onLifecycleEvent("com.bugsee.lifecycle.Launching", null);
        glue.onListenerAdded("dataRequest");
        assertTrue(host.events.isEmpty());
        glue.onListenerAdded("lifecycle");
        assertEquals(java.util.Collections.singletonList("lifecycle"), host.events);
        assertEquals("Launching", host.payloads.get(0).get("name"));
    }

    @Test
    public void pageStartAndRendererLossFailTheMainSurfaceClosedAndRebufferLifecycle() {
        glue.onListenerAdded("lifecycle");
        glue.publishSecureRectangles(new FakeCall().with("json", pub(1)));
        assertEquals(1, runtime.secure.serve(0)[1]);
        glue.onPageStarted();
        assertEquals(java.util.Arrays.asList(1, 0, 0, 1000, 2000), tail(runtime.secure.serve(0)));
        sdk.wrappers.get(0).onLifecycleEvent("com.bugsee.lifecycle.Launched", null);
        assertEquals("no re-buffering (A22): the live listener keeps receiving", java.util.Collections.singletonList("lifecycle"), host.events);
        glue.publishSecureRectangles(new FakeCall().with("json", pub(2)));
        assertEquals(java.util.Arrays.asList(1, 1, 1, 5, 5), tail(runtime.secure.serve(0)));
        glue.onRendererGone();
        assertEquals(java.util.Arrays.asList(1, 0, 0, 1000, 2000), tail(runtime.secure.serve(0)));
    }

    @Test
    public void pageStartDoesNotPurgeListenersSoTheNewPagesOwnListenersSurvive() {
        host.listeners.add("dataRequest");
        glue.onPageStarted();
        glue.onRendererGone();
        final List<String> answers = new ArrayList<>();
        sdk.wrappers.get(0).requestData("vh", answers::add);
        assertEquals("gated by hasListeners only", java.util.Collections.singletonList("dataRequest"), host.events);
        assertTrue(answers.isEmpty());
    }

    private static String pub(final int page) {
        return "{\"surface\":\"main\",\"page\":" + page + ",\"dpr\":1,\"viewportScale\":1,\"rects\":[[1,1,5,5]]}";
    }

    @Test
    public void pageStartAndRendererLossEmitPageChangedOnlyWithAListener() {
        glue.onPageStarted();
        assertTrue("no listener, no event", host.events.isEmpty());
        host.listeners.add("pageChanged");
        glue.onPageStarted();
        glue.onRendererGone();
        assertEquals(java.util.Arrays.asList("pageChanged", "pageChanged"), host.events);
        assertEquals(3, host.payloads.get(0).get("page"));
        assertEquals(4, host.payloads.get(1).get("page"));
        assertEquals(1, host.payloads.get(0).size());
    }

    @Test
    public void pageStartDropsNonMainLanesAndTheOverflowSet() {
        // regression probe: a non-main lane must not survive a reload
        glue.publishSecureRectangles(new FakeCall().with("json",
                "{\"surface\":\"modal\",\"page\":1,\"dpr\":1,\"viewportScale\":1,\"rects\":[[1,1,5,5]]}"));
        for (int i = 0; i < SecureRectangleStore.MAX_LANES; i++) {
            glue.publishSecureRectangles(new FakeCall().with("json",
                    "{\"surface\":\"s" + i + "\",\"page\":1,\"dpr\":1,\"viewportScale\":1,\"rects\":[[1,1,5,5]]}"));
        }
        glue.publishSecureRectangles(new FakeCall().with("json",
                "{\"surface\":\"overflowing\",\"page\":1,\"dpr\":1,\"viewportScale\":1,\"rects\":[[1,1,5,5]]}"));
        glue.onPageStarted();
        // only main (unknown, full display) remains: no modal, no s*, no overflow rectangle
        assertEquals(java.util.Arrays.asList(1, 0, 0, 1000, 2000), tail(runtime.secure.serve(0)));
        assertEquals(1, runtime.secure.laneCount());
        glue.publishSecureRectangles(new FakeCall().with("json", pub(2)));
        assertEquals(java.util.Arrays.asList(1, 1, 1, 5, 5), tail(runtime.secure.serve(0)));
        glue.publishSecureRectangles(new FakeCall().with("json",
                "{\"surface\":\"modal\",\"page\":2,\"dpr\":1,\"viewportScale\":1,\"rects\":[]}"));
        glue.onRendererGone();
        assertEquals("renderer loss drops them too", 1, runtime.secure.laneCount());
    }

    // ---- A25: the generation bumps at document commit ----------------------------------------------

    @Test
    public void navigationStartAloneChangesNothingWhenTheCommitHookIsInstalled() {
        glue.setCommitHook(true);
        host.listeners.add("pageChanged");
        final FakeCall first = new FakeCall().with("json", pub(1));
        glue.publishSecureRectangles(first);
        assertEquals(1, first.resolves);
        startThroughOurClient(); // the old document is still displayed
        assertEquals("no bump", 1, runtime.secure.page());
        assertEquals("main is not marked unknown: the old rectangles are still correct", java.util.Arrays.asList(1, 1, 1, 5, 5), tail(runtime.secure.serve(0)));
        assertTrue("and nothing is emitted", host.events.isEmpty());
        final FakeCall stillOld = new FakeCall().with("json", pub(1));
        glue.publishSecureRectangles(stillOld);
        assertEquals("the old document's publishes stay accepted", 1, stillOld.resolves);
    }

    @Test
    public void aCommitBumpsMarksMainUnknownEmitsAndMakesTheOldDocumentsPublishStale() {
        glue.setCommitHook(true);
        host.listeners.add("pageChanged");
        glue.publishSecureRectangles(new FakeCall().with("json", pub(1)));
        startThroughOurClient();
        glue.onDocumentCommitted();
        assertEquals(2, runtime.secure.page());
        assertEquals(java.util.Arrays.asList(1, 0, 0, 1000, 2000), tail(runtime.secure.serve(0)));
        assertEquals(java.util.Collections.singletonList("pageChanged"), host.events);
        assertEquals(2, host.payloads.get(0).get("page"));
        final FakeCall inFlight = new FakeCall().with("json", pub(1));
        glue.publishSecureRectangles(inFlight);
        assertEquals(java.util.Collections.singletonList("bugsee.publishSecureRectangles.stale"), inFlight.rejects);
        final FakeCall fresh = new FakeCall().with("json", pub(2));
        glue.publishSecureRectangles(fresh);
        assertEquals(1, fresh.resolves);
    }

    @Test
    public void rendererLossStillBumpsInCommitMode() {
        glue.setCommitHook(true);
        glue.onRendererGone();
        assertEquals(2, runtime.secure.page());
    }

    @Test
    public void api22FallbackBumpsAtPageStartAndIgnoresCommit() {
        glue.setCommitHook(false); // API 22: no onPageCommitVisible
        glue.onPageStarted();
        assertEquals(2, runtime.secure.page());
        glue.onDocumentCommitted();
        assertEquals("a commit never double-bumps in the fallback mode", 2, runtime.secure.page());
    }

    @Test
    public void aClientReplacedAfterLoadMakesNavigationStartBumpAgainAndAReinstalledOneStopsIt() {
        final boolean[] ours = {true};
        glue.setCommitProbe(() -> ours[0]);
        startThroughOurClient();
        assertEquals("our client is current: navigation start is a no-op", 1, runtime.secure.page());
        ours[0] = false; // another plugin called bridge.setWebViewClient(...)
        glue.onPageStarted();
        assertEquals("no commit callback can arrive any more: fall back to the page start", 2, runtime.secure.page());
        assertEquals(java.util.Arrays.asList(1, 0, 0, 1000, 2000), tail(runtime.secure.serve(0)));
        ours[0] = true; // re-installed
        startThroughOurClient();
        assertEquals(2, runtime.secure.page());
        glue.onDocumentCommitted();
        assertEquals("a commit-capable client bumps exactly once, at commit", 3, runtime.secure.page());
    }

    @Test
    public void aProbeThatThrowsFallsBackToTheStricterPageStartBump() {
        glue.setCommitProbe(() -> {
            throw new IllegalStateException("x");
        });
        glue.onPageStarted();
        assertEquals(2, runtime.secure.page());
    }

    @Test
    public void theCommitProbeIsActiveOnlyOnApi23WithOurClient() {
        final BridgeWebViewClient stock = new BridgeWebViewClient(null);
        final CommitAwareWebViewClient ours = new CommitAwareWebViewClient(null, glue);
        assertTrue(CommitAwareWebViewClient.isActive(ours, 23));
        assertTrue(CommitAwareWebViewClient.isActive(ours, 34));
        assertFalse("API 22 has no onPageCommitVisible", CommitAwareWebViewClient.isActive(ours, 22));
        assertFalse(CommitAwareWebViewClient.isActive(stock, 34));
        assertFalse(CommitAwareWebViewClient.isActive(null, 34));
    }

    /** A navigation start dispatched by OUR client: Capacitor's BridgeWebViewClient forwards it to the page listener. */
    private void startThroughOurClient() {
        ourClient().onPageStarted(null, null, null);
    }

    private CommitAwareWebViewClient ourClient() {
        return new CommitAwareWebViewClient(com.getcapacitor.BridgeTestAccess.bridgeWithListeners(
                java.util.Collections.singletonList(new PageListener(glue))), glue);
    }

    @Test
    public void aStartFromAForeignClientBumpsEvenWhenTheCachedClientIsOurs() {
        // A host called webView.setWebViewClient(...) directly: Capacitor's cached client is still ours, so the probe
        // says active, but no commit will ever arrive. The start reaches the page listener without our client.
        glue.setCommitHook(true);
        host.listeners.add("pageChanged");
        glue.publishSecureRectangles(new FakeCall().with("json", pub(1)));
        new PageListener(glue).onPageStarted(null);
        assertEquals(2, runtime.secure.page());
        assertEquals(java.util.Arrays.asList(1, 0, 0, 1000, 2000), tail(runtime.secure.serve(0)));
        assertEquals(java.util.Collections.singletonList("pageChanged"), host.events);
    }

    @Test
    public void aStartThroughOurClientDoesNotBumpAndItsCommitBumpsOnce() {
        glue.setCommitHook(true);
        final CommitAwareWebViewClient client = ourClient();
        client.onPageStarted(null, null, null);
        assertEquals(1, runtime.secure.page());
        client.onPageCommitVisible(null, null);
        assertEquals(2, runtime.secure.page());
        new PageListener(glue).onPageLoaded(null);
        assertEquals("the finished load after a commit changes nothing", 2, runtime.secure.page());
    }

    @Test
    public void aClientReplacedBetweenStartAndCommitBumpsWhenTheLoadFinishes() {
        final boolean[] ours = {true};
        glue.setCommitProbe(() -> ours[0]);
        host.listeners.add("pageChanged");
        glue.publishSecureRectangles(new FakeCall().with("json", pub(1)));
        startThroughOurClient();
        ours[0] = false; // replaced before the commit: the commit callback will never come
        new PageListener(glue).onPageLoaded(null);
        assertEquals(2, runtime.secure.page());
        assertEquals(java.util.Arrays.asList(1, 0, 0, 1000, 2000), tail(runtime.secure.serve(0)));
        assertEquals(java.util.Collections.singletonList("pageChanged"), host.events);
        new PageListener(glue).onPageLoaded(null);
        assertEquals("once", 2, runtime.secure.page());
    }

    @Test
    public void aClientReplacedBetweenStartAndCommitMakesTheNextPublishStale() {
        final boolean[] ours = {true};
        glue.setCommitProbe(() -> ours[0]);
        glue.publishSecureRectangles(new FakeCall().with("json", pub(1)));
        startThroughOurClient();
        ours[0] = false;
        final FakeCall publish = new FakeCall().with("json", pub(1)); // before onPageFinished
        glue.publishSecureRectangles(publish);
        assertEquals(java.util.Collections.singletonList("bugsee.publishSecureRectangles.stale"), publish.rejects);
        assertEquals(2, runtime.secure.page());
        assertEquals(java.util.Arrays.asList(1, 0, 0, 1000, 2000), tail(runtime.secure.serve(0)));
    }

    @Test
    public void theOldDocumentsMainRectanglesStayServedUntilTheCommit() {
        glue.setCommitHook(true);
        glue.publishSecureRectangles(new FakeCall().with("json", rects(1, "[[0,0,10,10]]")));
        final CommitAwareWebViewClient client = ourClient();
        client.onPageStarted(null, null, null);
        // the new document's script runs before its first frame and publishes with the token it read (still 1)
        final FakeCall early = new FakeCall().with("json", rects(1, "[]"));
        glue.publishSecureRectangles(early);
        assertEquals(1, early.resolves);
        assertEquals("the old frame is still painted: its rectangle stays masked",
                java.util.Arrays.asList(1, 0, 0, 10, 10), tail(runtime.secure.serve(0)));
        client.onPageCommitVisible(null, null);
        assertEquals(java.util.Arrays.asList(1, 0, 0, 1000, 2000), tail(runtime.secure.serve(0)));
    }

    @Test
    public void theOldDocumentsCopyIsServedAlongsideTheNewPublish() {
        glue.setCommitHook(true);
        glue.publishSecureRectangles(new FakeCall().with("json", rects(1, "[[0,0,10,10]]")));
        startThroughOurClient();
        glue.publishSecureRectangles(new FakeCall().with("json", rects(1, "[[20,20,30,30]]")));
        assertEquals(java.util.Arrays.asList(2, 20, 20, 30, 30, 0, 0, 10, 10), tail(runtime.secure.serve(0)));
    }

    @Test
    public void aNavigationThatNeverCommitsDropsTheOldCopyWhenTheLoadFinishes() {
        glue.setCommitHook(true);
        glue.publishSecureRectangles(new FakeCall().with("json", rects(1, "[[0,0,10,10]]")));
        startThroughOurClient();
        glue.publishSecureRectangles(new FakeCall().with("json", rects(1, "[]")));
        new PageListener(glue).onPageLoaded(null);
        assertEquals(1, runtime.secure.page());
        assertEquals(java.util.Collections.singletonList(0), tail(runtime.secure.serve(0)));
    }

    private static String rects(final int page, final String rects) {
        return "{\"surface\":\"main\",\"page\":" + page + ",\"dpr\":1,\"viewportScale\":1,\"rects\":" + rects + "}";
    }

    @Test
    public void theCommitClientCallsTheGlue() {
        glue.setCommitHook(true);
        new CommitAwareWebViewClient(null, glue).onPageCommitVisible(null, null);
        assertEquals(2, runtime.secure.page());
    }

    // ---- A26: a stale main publish notifies the current page ------------------------------------------

    @Test
    public void aStaleMainPublishEmitsPageChangedWithTheCurrentGeneration() {
        glue.setCommitHook(true);
        glue.onDocumentCommitted();
        glue.onDocumentCommitted();
        glue.publishSecureRectangles(new FakeCall().with("json", pub(3))); // the current page's narrow set
        assertEquals(java.util.Arrays.asList(1, 1, 1, 5, 5), tail(runtime.secure.serve(0)));
        host.listeners.add("pageChanged");
        final FakeCall stale = new FakeCall().with("json", pub(1));
        glue.publishSecureRectangles(stale);
        assertEquals(java.util.Collections.singletonList("bugsee.publishSecureRectangles.stale"), stale.rejects);
        assertEquals(java.util.Collections.singletonList("pageChanged"), host.events);
        assertEquals(3, host.payloads.get(0).get("page"));
        assertEquals(java.util.Arrays.asList(1, 0, 0, 1000, 2000), tail(runtime.secure.serve(0)));
    }

    @Test
    public void anInvalidMainPublishFromAnOldPageNotifiesTheCurrentPage() {
        glue.setCommitHook(true);
        glue.onDocumentCommitted();
        glue.onDocumentCommitted(); // current generation 3
        glue.publishSecureRectangles(new FakeCall().with("json", pub(3))); // the current page's narrow set
        assertEquals(java.util.Arrays.asList(1, 1, 1, 5, 5), tail(runtime.secure.serve(0)));
        host.listeners.add("pageChanged");
        host.events.clear();
        // the old document (token 1) sends a malformed publish: main is unknown and the current page must be told to republish
        final FakeCall bad = new FakeCall().with("json", "{\"surface\":\"main\",\"page\":1,\"unknownField\":1,\"rects\":[]}");
        glue.publishSecureRectangles(bad);
        assertEquals(java.util.Collections.singletonList("bugsee.publishSecureRectangles.invalid"), bad.rejects);
        assertEquals(java.util.Collections.singletonList("pageChanged"), host.events);
        assertEquals(3, host.payloads.get(0).get("page"));
        assertEquals("the narrow set is replaced by display bounds", java.util.Arrays.asList(1, 0, 0, 1000, 2000), tail(runtime.secure.serve(0)));
    }

    @Test
    public void anInvalidMainPublishForTheCurrentPageEmitsNothing() {
        glue.setCommitHook(true);
        glue.onDocumentCommitted();
        host.listeners.add("pageChanged");
        host.events.clear();
        final FakeCall bad = new FakeCall().with("json", "{\"surface\":\"main\",\"page\":2,\"unknownField\":1,\"rects\":[]}");
        glue.publishSecureRectangles(bad);
        assertEquals(java.util.Collections.singletonList("bugsee.publishSecureRectangles.invalid"), bad.rejects);
        assertTrue(host.events.isEmpty()); // JS gets the invalid reject for its own page
    }

    @Test
    public void aStaleNonMainPublishStoresAndEmitsNothing() {
        glue.setCommitHook(true);
        glue.onDocumentCommitted();
        host.listeners.add("pageChanged");
        host.events.clear();
        final FakeCall stale = new FakeCall().with("json",
                "{\"surface\":\"modal\",\"page\":1,\"dpr\":1,\"viewportScale\":1,\"rects\":[[1,1,5,5]]}");
        glue.publishSecureRectangles(stale);
        assertEquals(java.util.Collections.singletonList("bugsee.publishSecureRectangles.stale"), stale.rejects);
        assertTrue(host.events.isEmpty());
        assertEquals(1, runtime.secure.laneCount()); // only main (unknown) from the commit
    }

    @Test
    public void getStatusReportsThePageGeneration() {
        final FakeCall first = new FakeCall();
        glue.getStatus(first);
        assertEquals(1, first.resolved.get("page"));
        glue.onPageStarted();
        glue.onRendererGone();
        final FakeCall later = new FakeCall();
        glue.getStatus(later);
        assertEquals(3, later.resolved.get("page"));
        assertEquals(3, later.resolved.size());
    }

    @Test
    public void probeOldPagePublishInFlightAcrossPageStartIsStaleAndTheNewPageIsAccepted() {
        // Regression probe: the old page (token 1) publishes, the page navigates, the old page's
        // in-flight publish arrives, then the new page publishes with the token it read from getStatus.
        final FakeCall old1 = new FakeCall().with("json", pub(1));
        glue.publishSecureRectangles(old1);
        assertEquals(1, old1.resolves);
        glue.onPageStarted();
        final FakeCall inFlight = new FakeCall().with("json", pub(1));
        glue.publishSecureRectangles(inFlight);
        assertEquals(java.util.Collections.singletonList("bugsee.publishSecureRectangles.stale"), inFlight.rejects);
        assertEquals("the new page is still masked in full", java.util.Arrays.asList(1, 0, 0, 1000, 2000), tail(runtime.secure.serve(0)));

        final FakeCall status = new FakeCall();
        glue.getStatus(status);
        final int token = (Integer) status.resolved.get("page");
        final FakeCall fresh = new FakeCall().with("json", pub(token));
        glue.publishSecureRectangles(fresh);
        assertEquals(1, fresh.resolves);
        assertEquals(java.util.Arrays.asList(1, 1, 1, 5, 5), tail(runtime.secure.serve(0)));
    }

    @Test
    public void probeOppositeRaceNewPageReadTheOldTokenGetsStaleRereadsAndRepublishes() {
        // onPageStarted arrives late: the new page already read the OLD token and publishes.
        final FakeCall read = new FakeCall();
        glue.getStatus(read);
        final int oldToken = (Integer) read.resolved.get("page");
        final FakeCall early = new FakeCall().with("json", pub(oldToken));
        glue.publishSecureRectangles(early);
        assertEquals("accepted: native has not seen the page start yet", 1, early.resolves);
        glue.onPageStarted(); // late
        assertEquals("and is wiped at once", java.util.Arrays.asList(1, 0, 0, 1000, 2000), tail(runtime.secure.serve(0)));
        final FakeCall again = new FakeCall().with("json", pub(oldToken));
        glue.publishSecureRectangles(again);
        assertEquals(java.util.Collections.singletonList("bugsee.publishSecureRectangles.stale"), again.rejects);
        final FakeCall reread = new FakeCall();
        glue.getStatus(reread);
        assertEquals(oldToken + 1, reread.resolved.get("page"));
        final FakeCall ok = new FakeCall().with("json", pub((Integer) reread.resolved.get("page")));
        glue.publishSecureRectangles(ok);
        assertEquals(1, ok.resolves);
        assertEquals(java.util.Arrays.asList(1, 1, 1, 5, 5), tail(runtime.secure.serve(0)));
    }

    private static List<Integer> tail(final int[] buffer) {
        final List<Integer> out = new ArrayList<>();
        for (int i = 1; i < buffer.length; i++) {
            out.add(buffer[i]);
        }
        return out;
    }

    // ---- data calls (A29) ----

    @Test
    public void userIdentifierCallsReadTheirFieldsAndResolveWithTheIdentifier() {
        final FakeCall set = new FakeCall().with("identifier", "u-1");
        glue.setUserIdentifier(set);
        assertEquals(1, set.resolves);
        assertEquals(java.util.Collections.singletonList("setUserIdentifier:u-1"), dataCalls);

        userId = "u-1";
        final FakeCall get = new FakeCall();
        glue.getUserIdentifier(get);
        assertEquals(1, get.resolveWiths);
        assertEquals(0, get.resolves);
        assertEquals("u-1", get.resolved.get("identifier"));

        userId = null;
        final FakeCall none = new FakeCall();
        glue.getUserIdentifier(none);
        assertEquals(1, none.resolveWiths);
        assertTrue("null identifier is present as a null value", none.resolved.containsKey("identifier"));
        assertNull(none.resolved.get("identifier"));

        final FakeCall clear = new FakeCall();
        glue.clearUserIdentifier(clear);
        assertEquals(1, clear.resolves);
    }

    @Test
    public void attributeCallsReadNameAndJsonAndResolveWithJson() {
        attributeValue = Long.valueOf(7); // what the SDK reads back after the write
        final FakeCall set = new FakeCall().with("name", "plan").with("json", "7");
        glue.setAttribute(set);
        assertEquals(1, set.resolves);

        attributeValue = "pro";
        final FakeCall get = new FakeCall().with("name", "plan");
        glue.getAttribute(get);
        assertEquals("\"pro\"", get.resolved.get("json"));
        assertEquals(1, get.resolveWiths);

        attributeValue = null;
        final FakeCall absent = new FakeCall().with("name", "plan");
        glue.getAttribute(absent);
        assertTrue(absent.resolved.containsKey("json"));
        assertNull(absent.resolved.get("json"));

        allAttributes.put("a", Long.valueOf(1));
        final FakeCall all = new FakeCall();
        glue.getAllAttributes(all);
        assertEquals("{\"a\":1}", all.resolved.get("json"));

        final FakeCall clear = new FakeCall().with("name", "plan");
        glue.clearAttribute(clear);
        assertEquals(1, clear.resolves);
        final FakeCall clearAll = new FakeCall();
        glue.clearAllAttributes(clearAll);
        assertEquals(1, clearAll.resolves);
        assertEquals(java.util.Arrays.asList("setAttribute:plan=7:Long", "getAttribute:plan", "getAttribute:plan", "getAttribute:plan",
                "getAllAttributes", "clearAttribute:plan", "clearAllAttributes"), dataCalls);
    }

    @Test
    public void launchOptionReadsAnswerOneJsonTextEach() {
        launchOptions.put("a", Long.valueOf(1));
        hostLaunchOptions.put("$$x", "hidden");
        hostLaunchOptions.put("b", Boolean.TRUE);
        final FakeCall all = new FakeCall();
        glue.getLaunchOptions(all);
        assertEquals("{\"a\":1}", all.resolved.get("json"));
        assertEquals(1, all.resolveWiths);
        final FakeCall host = new FakeCall();
        glue.getHostLaunchOptions(host);
        assertEquals("{\"b\":true}", host.resolved.get("json"));
        assertEquals(1, host.resolveWiths);
        assertEquals(java.util.Arrays.asList("getLaunchOptions", "getHostLaunchOptions"), dataCalls);
        throwOnData = true;
        final FakeCall bad = new FakeCall();
        glue.getLaunchOptions(bad);
        assertEquals(java.util.Collections.singletonList("bugsee.getLaunchOptions.failed"), bad.rejects);
        final FakeCall badHost = new FakeCall();
        glue.getHostLaunchOptions(badHost);
        assertEquals(java.util.Collections.singletonList("bugsee.getHostLaunchOptions.failed"), badHost.rejects);
        assertEquals(0, bad.resolves + bad.resolveWiths + badHost.resolves + badHost.resolveWiths);
    }

    @Test
    public void theBuildTokenFingerprintAnswersOneFieldAndRejectsOnlyWhenTheReadFails() {
        glueOps.fingerprintSource = c -> "0123456789abcdef";
        final FakeCall call = new FakeCall();
        glue.getBuildTokenFingerprint(mock(android.content.Context.class), call);
        assertEquals("0123456789abcdef", call.resolved.get("fingerprint"));
        assertEquals(1, call.resolveWiths);
        glueOps.fingerprintSource = c -> {
            throw new IllegalStateException();
        };
        final FakeCall bad = new FakeCall();
        glue.getBuildTokenFingerprint(null, bad);
        assertEquals(java.util.Collections.singletonList("bugsee.getBuildTokenFingerprint.failed"), bad.rejects);
        assertEquals(0, bad.resolves + bad.resolveWiths);
    }

    @Test
    public void eventAndTraceReadTheirFields() {
        final FakeCall event = new FakeCall().with("name", "tap").with("paramsJson", "{\"n\":1}");
        glue.event(event);
        assertEquals(1, event.resolves);
        final FakeCall bare = new FakeCall().with("name", "tap").with("paramsJson", org.json.JSONObject.NULL);
        glue.event(bare);
        assertEquals(1, bare.resolves);
        final FakeCall trace = new FakeCall().with("name", "t").with("json", "true");
        glue.trace(trace);
        assertEquals(1, trace.resolves);
        assertEquals(java.util.Arrays.asList("event:tap:{n=1}", "event:tap:null", "trace:t=true"), dataCalls);
    }

    private interface DataGlueCall {
        void run(BridgeGlue glue, BridgeGlue.Call call);
    }

    @Test
    public void everyDataCallRejectsWithTheCodeOnlyForBadInputAndAnswersExactlyOnce() {
        final String[] names = {"setUserIdentifier", "setAttribute", "getAttribute", "clearAttribute", "event", "trace"};
        final DataGlueCall[] calls = {BridgeGlue::setUserIdentifier, BridgeGlue::setAttribute, BridgeGlue::getAttribute,
                BridgeGlue::clearAttribute, BridgeGlue::event, BridgeGlue::trace};
        for (int i = 0; i < names.length; i++) {
            final FakeCall call = new FakeCall().with("name", "").with("identifier", "").with("json", "{}").with("paramsJson", "[");
            calls[i].run(glue, call);
            assertEquals(names[i], java.util.Collections.singletonList("bugsee." + names[i] + ".invalid"), call.rejects);
            assertEquals(names[i], 0, call.resolves + call.resolveWiths);
        }
        assertTrue(dataCalls.isEmpty());
    }

    @Test
    public void everyDataCallFailsWithTheCodeOnlyWhenTheSdkThrows() {
        throwOnData = true;
        final String[] names = {"setUserIdentifier", "getUserIdentifier", "clearUserIdentifier", "setAttribute", "getAttribute",
                "getAllAttributes", "clearAttribute", "clearAllAttributes", "event", "trace"};
        final DataGlueCall[] calls = {BridgeGlue::setUserIdentifier, BridgeGlue::getUserIdentifier,
                BridgeGlue::clearUserIdentifier, BridgeGlue::setAttribute, BridgeGlue::getAttribute,
                BridgeGlue::getAllAttributes, BridgeGlue::clearAttribute, BridgeGlue::clearAllAttributes,
                BridgeGlue::event, BridgeGlue::trace};
        for (int i = 0; i < names.length; i++) {
            final FakeCall call = new FakeCall().with("name", "n").with("identifier", "i").with("json", "1");
            calls[i].run(glue, call);
            assertEquals(names[i], java.util.Collections.singletonList("bugsee." + names[i] + ".failed"), call.rejects);
            assertEquals(names[i], 0, call.resolves + call.resolveWiths);
        }
    }

    // ---- blackout calls (A34) ----

    @Test
    public void blackoutCallsResolveAndIsBlackoutResolvesWithABoolean() {
        final FakeCall start = new FakeCall();
        glue.startBlackout(start);
        assertEquals(1, start.resolves);
        final FakeCall get = new FakeCall();
        glue.isBlackout(get);
        assertEquals(1, get.resolveWiths);
        assertEquals(0, get.resolves);
        assertEquals(Boolean.TRUE, get.resolved.get("blackout"));
        final FakeCall end = new FakeCall();
        glue.endBlackout(end);
        assertEquals(1, end.resolves);
        final FakeCall off = new FakeCall();
        glue.isBlackout(off);
        assertEquals(Boolean.FALSE, off.resolved.get("blackout"));
        assertEquals(java.util.Arrays.asList("startBlackout", "isBlackout", "endBlackout", "isBlackout"), dataCalls);
    }

    @Test
    public void blackoutCallsRejectWithTheCodeOnlyWhenTheSdkThrows() {
        throwOnData = true;
        final String[] names = {"startBlackout", "endBlackout", "isBlackout"};
        final DataGlueCall[] calls = {BridgeGlue::startBlackout, BridgeGlue::endBlackout, BridgeGlue::isBlackout};
        for (int i = 0; i < names.length; i++) {
            final FakeCall call = new FakeCall();
            calls[i].run(glue, call);
            assertEquals(names[i], java.util.Collections.singletonList("bugsee." + names[i] + ".failed"), call.rejects);
            assertEquals(names[i], 0, call.resolves + call.resolveWiths);
        }
    }

    @Test
    public void captureViewHierarchyCallsTheSdkAndResolvesWithNothing() {
        final FakeCall call = new FakeCall();
        glue.captureViewHierarchy(call);
        assertEquals(1, call.resolves);
        assertEquals(0, call.resolveWiths);
        assertEquals(java.util.Collections.singletonList("captureViewHierarchy"), dataCalls);
    }

    @Test
    public void captureViewHierarchyRejectsWithTheCodeOnlyWhenTheSdkThrows() {
        throwOnData = true;
        final FakeCall call = new FakeCall();
        glue.captureViewHierarchy(call);
        assertEquals(java.util.Collections.singletonList("bugsee.captureViewHierarchy.failed"), call.rejects);
        assertEquals(0, call.resolves + call.resolveWiths);
    }

    // ---- report colors (A49) ----

    @Test
    public void setAppearanceResolvesWithTheSkippedNamesAndGetAppearanceWithTheColors() {
        final FakeCall set = new FakeCall().with("json", "{\"textColor\":\"#112233ff\"}");
        glue.setAppearance(set);
        assertEquals(1, set.resolveWiths);
        assertEquals("[]", set.resolved.get("json"));
        final FakeCall get = new FakeCall();
        glue.getAppearance(get);
        assertEquals(1, get.resolveWiths);
        assertEquals("{\"textColor\":\"#112233ff\"}", get.resolved.get("json"));
        assertEquals(java.util.Arrays.asList("setReportColor:Report::TextColor=" + 0xff112233,
                "getReportColor:Report::ActionBarColor", "getReportColor:Report::EditTextBackgroundColor",
                "getReportColor:Report::VersionColor", "getReportColor:Report::TextColor", "getReportColor:Report::HintColor",
                "getReportColor:Report::BackgroundColor", "getReportColor:Report::ActionBarTextColor",
                "getReportColor:Report::ActionBarButtonBackgroundClickedColor", "getReportColor:Report::SeverityLabelActiveColor"), dataCalls);
    }

    @Test
    public void setAppearanceRejectsInvalidAndFailedWithTheCodeOnly() {
        final FakeCall bad = new FakeCall().with("json", "{\"nope\":\"#112233ff\"}");
        glue.setAppearance(bad);
        assertEquals(java.util.Collections.singletonList("bugsee.setAppearance.invalid"), bad.rejects);
        assertEquals(0, bad.resolves + bad.resolveWiths);
        final FakeCall missing = new FakeCall();
        glue.setAppearance(missing);
        assertEquals(java.util.Collections.singletonList("bugsee.setAppearance.invalid"), missing.rejects);
        throwOnData = true;
        final FakeCall set = new FakeCall().with("json", "{\"textColor\":\"#112233ff\"}");
        glue.setAppearance(set);
        assertEquals(java.util.Collections.singletonList("bugsee.setAppearance.failed"), set.rejects);
        final FakeCall get = new FakeCall();
        glue.getAppearance(get);
        assertEquals(java.util.Collections.singletonList("bugsee.getAppearance.failed"), get.rejects);
        assertEquals(0, set.resolves + set.resolveWiths + get.resolves + get.resolveWiths);
    }

    // ---- error calls (A30) ----

    /** The A43 document text for an error named E with the given message. */
    private static String doc(final String message) {
        return "{\"name\":\"E\",\"message\":\"" + message + "\",\"frames\":[],\"signature\":\"abc\"}";
    }

    /** The A43 bridge payload (document as text) plus top-level extras. */
    private static String err(final String message, final String extra) {
        return "{\"document\":" + org.json.JSONObject.quote(doc(message)) + extra + "}";
    }

    private static final String ERR_JSON = err("m", "");

    @Test
    public void errorCallsReadTheJsonFieldAndResolveWithNothing() {
        final FakeCall a = new FakeCall().with("json", ERR_JSON);
        glue.logException(a);
        final FakeCall b = new FakeCall().with("json", err("m", ",\"domain\":\"D\",\"skipFrames\":2"));
        glue.logException(b);
        final FakeCall c = new FakeCall().with("json", ERR_JSON);
        glue.logUnhandledException(c);
        final FakeCall d = new FakeCall();
        glue.testNativeCrash(d);
        assertEquals(1, posted.size());
        posted.get(0).run();
        for (final FakeCall call : new FakeCall[] {a, b, c, d}) {
            assertEquals(1, call.resolves);
            assertEquals(0, call.resolveWiths);
            assertTrue(call.rejects.isEmpty());
        }
        assertEquals(java.util.Arrays.asList("logException:" + doc("m"), "logException:" + doc("m") + ":D:2",
                "logUnhandledException:" + doc("m"), "testCrash"), errorCalls);
    }

    @Test
    public void errorCallsRejectInvalidCodeOnlyAndNeverTouchTheSdk() {
        final FakeCall a = new FakeCall();
        glue.logException(a);
        final FakeCall b = new FakeCall().with("json", "{\"name\":\"E\"}");
        glue.logUnhandledException(b);
        final FakeCall c = new FakeCall().with("data", ERR_JSON);
        glue.logException(c);
        assertEquals(java.util.Arrays.asList("bugsee.logException.invalid"), a.rejects);
        assertEquals(java.util.Arrays.asList("bugsee.logUnhandledException.invalid"), b.rejects);
        assertEquals(java.util.Arrays.asList("bugsee.logException.invalid"), c.rejects);
        assertEquals(0, a.resolves + b.resolves + c.resolves);
        assertTrue(errorCalls.isEmpty());
    }

    @Test
    public void errorCallsRejectFailedCodeOnlyWhenTheSdkThrows() {
        throwOnData = true;
        final FakeCall a = new FakeCall().with("json", ERR_JSON);
        glue.logException(a);
        final FakeCall b = new FakeCall().with("json", ERR_JSON);
        glue.logUnhandledException(b);
        assertEquals(java.util.Arrays.asList("bugsee.logException.failed"), a.rejects);
        assertEquals(java.util.Arrays.asList("bugsee.logUnhandledException.failed"), b.rejects);
        assertEquals(0, a.resolves + b.resolves);
    }

    // ---- error lanes (A30): a fatal is not queued behind handled reports ----

    private static final java.util.concurrent.TimeUnit SEC = java.util.concurrent.TimeUnit.SECONDS;

    @Test
    public void aFatalReportIsNotQueuedBehindHandledReports() throws Exception {
        glueOps.useErrorLanes(testLane("t-handled", 8), testLane("t-fatal", 8));
        holdHandled = new java.util.concurrent.CountDownLatch(1);
        final FakeCall first = new FakeCall().with("json", ERR_JSON);
        final FakeCall second = new FakeCall().with("json", ERR_JSON);
        glue.logException(first);
        glue.logException(second);
        assertTrue("the SDK is inside the first handled report", handledEntered.await(5, SEC));
        final FakeCall fatal = new FakeCall().with("json", ERR_JSON);
        glue.logUnhandledException(fatal);
        assertTrue("the fatal report is answered while handled reports are still blocked", fatal.answered.await(5, SEC));
        assertEquals(1, fatal.resolves);
        assertEquals(java.util.Arrays.asList("logUnhandledException:" + doc("m")), errorCalls);
        assertEquals(0, first.resolves);
        assertEquals(0, second.resolves);
        holdHandled.countDown();
        assertTrue(first.answered.await(5, SEC));
        assertTrue(second.answered.await(5, SEC));
        assertEquals(1, first.resolves);
        assertEquals(1, second.resolves);
    }

    @Test
    public void errorCallsReturnToThePluginThreadAtOnce() throws Exception {
        glueOps.useErrorLanes(testLane("t-handled", 8), testLane("t-fatal", 8));
        holdHandled = new java.util.concurrent.CountDownLatch(1);
        final FakeCall a = new FakeCall().with("json", ERR_JSON);
        glue.logException(a); // would block here if it ran inline
        assertTrue(handledEntered.await(5, SEC));
        assertEquals(0, a.resolves);
        holdHandled.countDown();
        assertTrue(a.answered.await(5, SEC));
    }

    @Test
    public void handledReportsKeepTheirCallOrderOnTheirLane() throws Exception {
        glueOps.useErrorLanes(testLane("t-handled", 8), testLane("t-fatal", 8));
        final FakeCall[] calls = new FakeCall[5];
        for (int i = 0; i < calls.length; i++) {
            calls[i] = new FakeCall().with("json", err("m" + i, ""));
            glue.logException(calls[i]);
        }
        for (final FakeCall call : calls) {
            assertTrue(call.answered.await(5, SEC));
        }
        assertEquals(java.util.Arrays.asList("logException:" + doc("m0"), "logException:" + doc("m1"), "logException:" + doc("m2"),
                "logException:" + doc("m3"), "logException:" + doc("m4")), errorCalls);
    }

    @Test
    public void unhandledReportsKeepTheirCallOrderOnTheirLane() throws Exception {
        glueOps.useErrorLanes(testLane("t-handled", 8), testLane("t-fatal", 8));
        final FakeCall[] calls = new FakeCall[4];
        for (int i = 0; i < calls.length; i++) {
            calls[i] = new FakeCall().with("json", err("m" + i, ""));
            glue.logUnhandledException(calls[i]);
        }
        for (final FakeCall call : calls) {
            assertTrue(call.answered.await(5, SEC));
        }
        assertEquals(java.util.Arrays.asList("logUnhandledException:" + doc("m0"), "logUnhandledException:" + doc("m1"),
                "logUnhandledException:" + doc("m2"), "logUnhandledException:" + doc("m3")), errorCalls);
    }

    @Test
    public void aFullLaneRefusesWithFailedAndTheOtherLaneIsUnaffected() throws Exception {
        glueOps.useErrorLanes(testLane("t-handled", 2), testLane("t-fatal", 2));
        holdHandled = new java.util.concurrent.CountDownLatch(1);
        glue.logException(new FakeCall().with("json", ERR_JSON));
        assertTrue(handledEntered.await(5, SEC));
        final FakeCall q1 = new FakeCall().with("json", ERR_JSON);
        final FakeCall q2 = new FakeCall().with("json", ERR_JSON);
        glue.logException(q1);
        glue.logException(q2);
        final FakeCall overflow = new FakeCall().with("json", ERR_JSON);
        glue.logException(overflow);
        assertEquals(java.util.Arrays.asList("bugsee.logException.failed"), overflow.rejects);
        assertEquals(0, overflow.resolves);
        final FakeCall fatal = new FakeCall().with("json", ERR_JSON);
        glue.logUnhandledException(fatal);
        assertTrue(fatal.answered.await(5, SEC));
        assertEquals(1, fatal.resolves);
        holdHandled.countDown();
        assertTrue(q1.answered.await(5, SEC));
        assertTrue(q2.answered.await(5, SEC));
        assertEquals(1, q1.resolves);
        assertEquals(1, q2.resolves);
    }

    @Test
    public void anInvalidPayloadAnswersInvalidEvenWhenItsLaneIsFull() throws Exception {
        glueOps.useErrorLanes(testLane("t-handled", 1), testLane("t-fatal", 1));
        holdHandled = new java.util.concurrent.CountDownLatch(1);
        glue.logException(new FakeCall().with("json", ERR_JSON));
        assertTrue(handledEntered.await(5, SEC));
        glue.logException(new FakeCall().with("json", ERR_JSON)); // fills the queue
        final FakeCall bad = new FakeCall().with("json", "{\"name\":\"E\"}");
        glue.logException(bad);
        assertEquals(java.util.Arrays.asList("bugsee.logException.invalid"), bad.rejects);
        final FakeCall valid = new FakeCall().with("json", ERR_JSON);
        glue.logException(valid);
        assertEquals(java.util.Arrays.asList("bugsee.logException.failed"), valid.rejects);
        holdHandled.countDown();
    }

    @Test
    public void aRefusedFatalReportAnswersFailedCodeOnly() {
        glueOps.useErrorLanes(Runnable::run, task -> {
            throw new java.util.concurrent.RejectedExecutionException();
        });
        final FakeCall fatal = new FakeCall().with("json", ERR_JSON);
        glue.logUnhandledException(fatal);
        assertEquals(java.util.Arrays.asList("bugsee.logUnhandledException.failed"), fatal.rejects);
        assertTrue(errorCalls.isEmpty());
    }

    @Test
    public void productionOpsShareTheTwoProcessWideLanesAndClosingOneInstanceLeavesTheOther() throws Exception {
        final BridgeOps first = new BridgeOps(runtime, null, null);
        final BridgeOps second = new BridgeOps(runtime, null, null);
        final String[] names = new String[2];
        final java.util.concurrent.CountDownLatch done = new java.util.concurrent.CountDownLatch(2);
        first.handledLane().execute(() -> {
            names[0] = Thread.currentThread().getName();
            done.countDown();
        });
        first.closeErrorLanes();
        second.handledLane().execute(() -> { // still open for the other instance, and the same thread
            names[1] = Thread.currentThread().getName();
            done.countDown();
        });
        assertTrue(done.await(5, SEC));
        assertEquals(names[0], names[1]);
        try {
            first.handledLane().execute(() -> { });
            org.junit.Assert.fail("a closed instance sends nothing");
        } catch (final java.util.concurrent.RejectedExecutionException expected) {
            // refused: its caller answers failed
        }
    }

    @Test
    public void theLanesAreDistinctNamedDaemonThreads() throws Exception {
        final BridgeOps fresh = new BridgeOps(runtime, null, null);
        final String[] names = new String[2];
        final boolean[] daemon = new boolean[2];
        final java.util.concurrent.CountDownLatch done = new java.util.concurrent.CountDownLatch(2);
        fresh.handledLane().execute(() -> {
            names[0] = Thread.currentThread().getName();
            daemon[0] = Thread.currentThread().isDaemon();
            done.countDown();
        });
        fresh.unhandledLane().execute(() -> {
            names[1] = Thread.currentThread().getName();
            daemon[1] = Thread.currentThread().isDaemon();
            done.countDown();
        });
        assertTrue(done.await(5, SEC));
        assertEquals("bugsee-capacitor-exceptions", names[0]);
        assertEquals("bugsee-capacitor-fatal", names[1]);
        assertTrue(daemon[0] && daemon[1]);
    }

    @Test
    public void anAnswerThatThrowsIsRetriedOnceAsFailedAndNothingEscapesTheLane() throws Exception {
        glueOps.useErrorLanes(testLane("t-handled", 8), testLane("t-fatal", 8));
        final FakeCall call = new FakeCall().with("json", ERR_JSON);
        call.throwOnAnswers = 1; // the resolve throws; the call must still be answered
        glue.logException(call);
        assertTrue(call.answered.await(5, SEC));
        assertEquals(java.util.Arrays.asList("bugsee.logException.failed"), call.rejects);
        assertEquals(0, call.resolves);
        // The lane thread survived: the next report is answered.
        final FakeCall next = new FakeCall().with("json", ERR_JSON);
        glue.logException(next);
        assertTrue(next.answered.await(5, SEC));
        assertEquals(1, next.resolves);
    }

    @Test
    public void anAnswerThatKeepsThrowingIsGivenUpWithoutKillingTheLane() throws Exception {
        glueOps.useErrorLanes(testLane("t-handled", 8), testLane("t-fatal", 8));
        final FakeCall call = new FakeCall().with("json", ERR_JSON);
        call.throwOnAnswers = 2;
        glue.logUnhandledException(call);
        final FakeCall next = new FakeCall().with("json", ERR_JSON);
        glue.logUnhandledException(next);
        assertTrue(next.answered.await(5, SEC));
        assertEquals(1, next.resolves);
        assertEquals(0, call.throwOnAnswers);
        assertEquals(0, call.resolves);
        assertTrue(call.rejects.isEmpty());
    }

    @Test
    public void aStopMakesTheReportsStillQueuedStaleAndTheOneInFlightFinishes() throws Exception {
        glueOps.useErrorLanes(testLane("t-handled", 8), testLane("t-fatal", 8));
        holdHandled = new java.util.concurrent.CountDownLatch(1);
        final FakeCall inFlight = new FakeCall().with("json", ERR_JSON);
        final FakeCall queued = new FakeCall().with("json", ERR_JSON);
        glue.logException(inFlight);
        glue.logException(queued);
        assertTrue(handledEntered.await(5, SEC));
        final FakeCall stop = new FakeCall();
        glue.stop(stop);
        assertEquals(1, stop.resolves);
        final FakeCall after = new FakeCall().with("json", ERR_JSON); // a report of the next run is not stale
        glue.logException(after);
        holdHandled.countDown();
        assertTrue(inFlight.answered.await(5, SEC));
        assertTrue(queued.answered.await(5, SEC));
        assertTrue(after.answered.await(5, SEC));
        assertEquals(1, inFlight.resolves);
        assertEquals(java.util.Arrays.asList("bugsee.logException.stale"), queued.rejects);
        assertEquals(0, queued.resolves);
        assertEquals(1, after.resolves);
        assertEquals(2, errorCalls.size()); // the in-flight one and the later one; the stale one never reached the SDK
    }

    @Test
    public void aStopAlsoMakesAQueuedUnhandledReportStale() throws Exception {
        final java.util.concurrent.CountDownLatch gate = new java.util.concurrent.CountDownLatch(1);
        final java.util.concurrent.ExecutorService fatal = java.util.concurrent.Executors.newSingleThreadExecutor();
        try {
            // Hold the fatal lane's thread with a task of the test's own, so the report waits in the queue.
            final java.util.concurrent.CountDownLatch busy = new java.util.concurrent.CountDownLatch(1);
            glueOps.useErrorLanes(Runnable::run, fatal);
            fatal.execute(() -> {
                busy.countDown();
                try {
                    gate.await(5, SEC);
                } catch (final InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
            });
            assertTrue(busy.await(5, SEC));
            final FakeCall queued = new FakeCall().with("json", ERR_JSON);
            glue.logUnhandledException(queued);
            glue.stop(new FakeCall());
            gate.countDown();
            assertTrue(queued.answered.await(5, SEC));
            assertEquals(java.util.Arrays.asList("bugsee.logUnhandledException.stale"), queued.rejects);
            assertTrue(errorCalls.isEmpty());
        } finally {
            fatal.shutdownNow();
        }
    }

    @Test
    public void aStopThroughAnotherPluginInstanceMakesTheQueuedReportsOfADestroyedOneStale() throws Exception {
        glueOps.useErrorLanes(testLane("t-handled", 8), testLane("t-fatal", 8));
        holdHandled = new java.util.concurrent.CountDownLatch(1);
        final FakeCall inFlight = new FakeCall().with("json", ERR_JSON);
        final FakeCall queued = new FakeCall().with("json", ERR_JSON);
        glue.logException(inFlight);
        glue.logException(queued);
        assertTrue(handledEntered.await(5, SEC));
        glue.onDestroy(); // the lanes keep draining
        final BridgeOps.SdkPort failingSdk = mock(BridgeOps.SdkPort.class);
        org.mockito.Mockito.doThrow(new IllegalStateException("secret native text")).when(failingSdk).stop(any()); // a stop that fails still ends the run
        final BridgeOps second = new BridgeOps(runtime, null, failingSdk, (task, ms) -> () -> { }, (java.util.concurrent.Executor) posted::add);
        second.stop(outcome -> { }); // bumps the process-wide run
        holdHandled.countDown();
        assertTrue(queued.answered.await(5, SEC));
        assertTrue(inFlight.answered.await(5, SEC));
        assertEquals(java.util.Arrays.asList("bugsee.logException.stale"), queued.rejects);
        assertEquals(1, inFlight.resolves);
        assertEquals(1, errorCalls.size()); // only the in-flight one reached the SDK
    }

    @Test
    public void destroyingThePluginFilesTheAcceptedReportsAndRefusesLaterCalls() throws Exception {
        glueOps.useErrorLanes(testLane("t-handled", 8), testLane("t-fatal", 8));
        holdHandled = new java.util.concurrent.CountDownLatch(1);
        final FakeCall first = new FakeCall().with("json", ERR_JSON);
        final FakeCall second = new FakeCall().with("json", ERR_JSON);
        glue.logException(first);
        glue.logException(second);
        assertTrue(handledEntered.await(5, SEC));
        glue.onDestroy();
        final FakeCall late = new FakeCall().with("json", ERR_JSON);
        glue.logException(late);
        assertEquals("a closed instance refuses at once", java.util.Arrays.asList("bugsee.logException.failed"), late.rejects);
        final FakeCall lateFatal = new FakeCall().with("json", ERR_JSON);
        glue.logUnhandledException(lateFatal);
        assertEquals(java.util.Arrays.asList("bugsee.logUnhandledException.failed"), lateFatal.rejects);
        holdHandled.countDown();
        assertTrue(first.answered.await(5, SEC));
        assertTrue(second.answered.await(5, SEC));
        assertEquals(1, first.resolves);
        assertEquals(1, second.resolves);
        glue.onDestroy(); // twice is harmless
    }

    @Test
    public void aSpanStartAfterDestroyIsRefusedBeforeTheSdkIsAsked() {
        final FakeCall before = new FakeCall().with("name", "n").with("operation", "o");
        glue.startTransaction(before);
        assertEquals("the SDK answers no span here", java.util.Arrays.asList("bugsee.startTransaction.unavailable"), before.rejects);
        glue.onDestroy();
        final FakeCall late = new FakeCall().with("name", "n").with("operation", "o");
        glue.startTransaction(late);
        assertEquals(java.util.Arrays.asList("bugsee.startTransaction.failed"), late.rejects);
    }

    @Test
    public void testNativeCrashResolvesAndTheSdkThrowIsNotSwallowed() {
        throwOnData = true;
        final FakeCall c = new FakeCall();
        glue.testNativeCrash(c);
        assertEquals(1, c.resolves);
        assertTrue(c.rejects.isEmpty());
        assertEquals(1, posted.size());
        try {
            posted.get(0).run();
            org.junit.Assert.fail("the SDK's test crash must escape");
        } catch (final IllegalStateException expected) {
            assertEquals(java.util.Arrays.asList("testCrash"), errorCalls);
        }
    }

    // ---- report calls (A31) ----

    @Test
    public void uploadReadsItsFieldsAndResolvesWithNothing() {
        final FakeCall c = new FakeCall().with("summary", "s").with("description", "d").with("severity", 4)
                .with("labelsJson", "[\"a\",\"b\"]").with("videoIncluded", false);
        glue.upload(c);
        assertEquals(1, c.resolves);
        assertEquals(0, c.resolveWiths);
        assertTrue(c.rejects.isEmpty());
        assertEquals(java.util.Collections.singletonList("upload:s|d|Critical|[a, b]|false"), reportCalls);
    }

    @Test
    public void uploadWithoutSeverityOrLabelsPassesNullsToTheSdk() {
        final FakeCall c = new FakeCall().with("summary", "").with("description", "").with("videoIncluded", true);
        glue.upload(c);
        assertEquals(1, c.resolves);
        assertEquals(java.util.Collections.singletonList("upload:||null|null|true"), reportCalls);
    }

    @Test
    public void uploadRejectsInvalidAndFailedWithTheCodeOnly() {
        final FakeCall bad = new FakeCall().with("summary", "s").with("description", "d").with("severity", 9).with("videoIncluded", true);
        glue.upload(bad);
        assertEquals(java.util.Collections.singletonList("bugsee.upload.invalid"), bad.rejects);
        assertTrue(reportCalls.isEmpty());
        throwOnData = true;
        final FakeCall boom = new FakeCall().with("summary", "s").with("description", "d").with("videoIncluded", true);
        glue.upload(boom);
        assertEquals(java.util.Collections.singletonList("bugsee.upload.failed"), boom.rejects);
        assertEquals(0, boom.resolves);
    }

    // ---- notifications (A38) ----

    @Test
    public void notifyReadsItsFieldsAndResolvesWithNothing() {
        final FakeCall c = new FakeCall().with("title", "t").with("body", "b").with("severity", 5)
                .with("fieldsJson", "{\"k\":\"v\",\"a\":\"z\"}").with("urgent", true);
        glue.notify(c);
        assertEquals(1, c.resolves);
        assertEquals(0, c.resolveWiths);
        assertTrue(c.rejects.isEmpty());
        assertEquals(java.util.Collections.singletonList("notify:t|b|Blocker|{k=v, a=z}|true"), reportCalls);
    }

    @Test
    public void notifyWithOnlyATitleAndUrgentFalsePassesNullsToTheSdk() {
        final FakeCall c = new FakeCall().with("title", "t").with("urgent", false);
        glue.notify(c);
        assertEquals(1, c.resolves);
        assertEquals(java.util.Collections.singletonList("notify:t|null|null|null|false"), reportCalls);
    }

    @Test
    public void notifyRejectsInvalidAndFailedWithTheCodeOnly() {
        final FakeCall bad = new FakeCall().with("title", "").with("urgent", false);
        glue.notify(bad);
        assertEquals(java.util.Collections.singletonList("bugsee.notify.invalid"), bad.rejects);
        assertTrue(reportCalls.isEmpty());
        final FakeCall noUrgent = new FakeCall().with("title", "t");
        glue.notify(noUrgent);
        assertEquals(java.util.Collections.singletonList("bugsee.notify.invalid"), noUrgent.rejects);
        throwOnData = true;
        final FakeCall boom = new FakeCall().with("title", "t").with("urgent", false);
        glue.notify(boom);
        assertEquals(java.util.Collections.singletonList("bugsee.notify.failed"), boom.rejects);
        assertEquals(0, boom.resolves);
    }

    @Test
    public void showReportDialogRunsOnTheMainExecutorAndResolvesAfterTheSdkCall() {
        final FakeCall c = new FakeCall().with("summary", "s").with("description", org.json.JSONObject.NULL).with("severity", 2)
                .with("labelsJson", "[\"x\"]");
        glue.showReportDialog(c);
        assertTrue("nothing runs on the calling thread", reportCalls.isEmpty());
        assertEquals(0, c.resolves);
        assertEquals(1, posted.size());
        posted.get(0).run();
        assertEquals(java.util.Collections.singletonList("showReportDialog:s|null|Medium|[x]"), reportCalls);
        assertEquals(1, c.resolves);
        assertTrue(c.rejects.isEmpty());
    }

    @Test
    public void showReportDialogRejectsInvalidWithoutPostingAndFailedWhenTheSdkThrows() {
        final FakeCall bad = new FakeCall().with("summary", 5);
        glue.showReportDialog(bad);
        assertEquals(java.util.Collections.singletonList("bugsee.showReportDialog.invalid"), bad.rejects);
        assertTrue(posted.isEmpty());
        throwOnData = true;
        final FakeCall boom = new FakeCall();
        glue.showReportDialog(boom);
        posted.get(0).run();
        assertEquals(java.util.Collections.singletonList("bugsee.showReportDialog.failed"), boom.rejects);
        assertEquals(0, boom.resolves);
    }
}
