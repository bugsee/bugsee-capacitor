package com.bugsee.capacitor;

import android.util.DisplayMetrics;
import android.view.Display;
import android.view.View;
import android.view.ViewTreeObserver;

import com.bugsee.capacitor.TestSupport.FakeEnv;
import com.bugsee.capacitor.TestSupport.FakeSdk;
import com.bugsee.library.contracts.exchange.BugseeExchangeFactory;
import com.bugsee.library.contracts.exchange.NetworkEvent;
import com.bugsee.library.contracts.internal.BugseeWrapperChannel;

import org.json.JSONObject;
import org.mockito.ArgumentCaptor;
import org.junit.Test;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.TimeUnit;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Added by the retroactive TDD evidence pass (see next/docs/tdd-evidence.md). Each test pins a behaviour that a
 * deliberate mutation of the production code left undetected.
 */
public class MutationSurvivorsTest {
    @Test
    public void nonFiniteLifecycleDataIsNeverSerialised() {
        assertNull(EmitterHub.toJsonText(Double.NaN));
        assertNull(EmitterHub.toJsonText(Double.POSITIVE_INFINITY));
        assertEquals("1.5", EmitterHub.toJsonText(1.5));
    }

    @Test
    public void clearingADifferentEmitterLeavesTheCurrentOneAttached() {
        final EmitterHub hub = new EmitterHub();
        final TestSupport.FakeEmitter current = new TestSupport.FakeEmitter();
        final TestSupport.FakeEmitter other = new TestSupport.FakeEmitter();
        hub.setEmitter(current);
        hub.lifecycleListenerAttached(current);
        hub.clearEmitter(other);
        hub.lifecycle("Launched", null);
        assertEquals(1, current.lifecycleNames.size());
    }

    @Test
    public void aReplacedEmitterMustAttachItsOwnListenerBeforeReceivingEvents() {
        final EmitterHub hub = new EmitterHub();
        final TestSupport.FakeEmitter first = new TestSupport.FakeEmitter();
        final TestSupport.FakeEmitter second = new TestSupport.FakeEmitter();
        hub.setEmitter(first);
        hub.lifecycleListenerAttached(first);
        hub.setEmitter(null);
        hub.setEmitter(second);
        hub.lifecycle("Launched", null);
        assertTrue("held until the new emitter's JS listener attaches", second.lifecycleNames.isEmpty());
        hub.lifecycleListenerAttached(second);
        assertEquals(1, second.lifecycleNames.size());
    }

    @Test
    public void theBrokerDeadlineIsTheConfiguredOneNotALongerOne() throws Exception {
        final EmitterHub hub = new EmitterHub();
        final TestSupport.FakeEmitter emitter = new TestSupport.FakeEmitter();
        hub.setEmitter(emitter);
        final DataRequestBroker broker = new DataRequestBroker(hub, TestSupport.PLACED, 40);
        final CountDownLatch latch = new CountDownLatch(1);
        broker.request("vh", answer -> latch.countDown());
        assertTrue("answered well within a second of a 40 ms deadline", latch.await(1, TimeUnit.SECONDS));
    }

    @Test
    public void nonFiniteNumbersAreNotNumbers() {
        assertNull(PayloadJson.number(Double.NaN));
        assertNull(PayloadJson.number(Double.NEGATIVE_INFINITY));
        assertNull(PayloadJson.integral(Double.POSITIVE_INFINITY));
    }

    @Test
    public void stringReadsOnlyRealStrings() throws Exception {
        final JSONObject o = new JSONObject("{\"a\":1,\"b\":\"x\",\"c\":true}");
        assertNull(PayloadJson.string(o, "a"));
        assertNull(PayloadJson.string(o, "c"));
        assertNull(PayloadJson.string(o, "missing"));
        assertEquals("x", PayloadJson.string(o, "b"));
    }

    // ---- identity and registry ----

    @Test
    public void identityContextDropsNullEntriesAndIsAnImmutableCopy() {
        final Map<String, String> in = new HashMap<>();
        in.put("a", null);
        in.put(null, "x");
        in.put("k", "v");
        final WrapperIdentity id = new WrapperIdentity("capacitor", "1", "2", in);
        assertEquals(1, id.context.size());
        assertEquals("v", id.context.get("k"));
        in.put("later", "y");
        assertFalse(id.context.containsKey("later"));
        try {
            id.context.put("z", "z");
            fail("the context must be read-only");
        } catch (final UnsupportedOperationException expected) {
            // ok
        }
    }

    @Test
    public void aNullChannelNeverReplacesTheCurrentOne() {
        final FakeSdk sdk = new FakeSdk();
        final WrapperRuntime runtime = TestSupport.runtime(new FakeEnv(), sdk);
        runtime.registry.register(WrapperIdentity.initial());
        final BugseeWrapperChannel kept = runtime.registry.channel();
        runtime.registry.onChannel(runtime.registry.currentWrapper(), null);
        assertSame(kept, runtime.registry.channel());
    }

    @Test
    public void theWrapperServesTheSecureRectanglesOfItsOwnStore() {
        final FakeSdk sdk = new FakeSdk();
        final WrapperRuntime runtime = TestSupport.runtime(new FakeEnv(), sdk);
        runtime.registry.register(WrapperIdentity.initial());
        runtime.secure.publish(1, "main", 1.0, 1.0, new double[] {0, 0, 10, 10});
        final int[] buffer = sdk.wrappers.get(0).getSecureRectangles(0);
        assertEquals(6, buffer.length);
        assertEquals(1, buffer[1]);
        assertEquals(10, buffer[4]);
        assertEquals(10, buffer[5]);
    }

    // ---- bridge ops ----

    @Test
    public void aLaunchCallbackThatFiresTwiceAnswersOnce() {
        final FakeSdk sdk = new FakeSdk();
        final WrapperRuntime runtime = TestSupport.runtime(new FakeEnv(), sdk);
        final BridgeOps ops = new BridgeOps(runtime, null, new BridgeOps.SdkPort() {
            @Override
            public void launch(final android.content.Context c, final String t, final Map<String, java.io.Serializable> o,
                               final com.bugsee.library.contracts.common.Callback1<Boolean> done) {
                done.run(Boolean.TRUE);
                done.run(Boolean.FALSE);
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
            public void setUserIdentifier(final String identifier) {}

            @Override
            public String getUserIdentifier() {
                return null;
            }

            @Override
            public void clearUserIdentifier() {}

            @Override
            public void setAttribute(final String name, final java.io.Serializable value) {}

            @Override
            public Object getAttribute(final String name) {
                return null;
            }

            @Override
            public Map<String, Object> getAllAttributes() {
                return new HashMap<>();
            }

            @Override
            public Map<String, Object> getLaunchOptions() {
                return new HashMap<>();
            }

            @Override
            public Map<String, Object> getHostLaunchOptions() {
                return new HashMap<>();
            }

            @Override
            public void clearAttribute(final String name) {}

            @Override
            public void clearAllAttributes() {}

            @Override
            public void event(final String name, final HashMap<String, Object> params) {}

            @Override
            public void trace(final String name, final Object value) {}

            @Override
            public void captureViewHierarchy() {}

            @Override
            public void setReportColor(final String key, final int argb) {}

            @Override
            public Integer getReportColor(final String key) {
                return null;
            }

            @Override
            public void startBlackout() {}

            @Override
            public void endBlackout() {}

            @Override
            public boolean isBlackout() {
                return false;
            }

            @Override
            public void logException(final Throwable throwable) {}

            @Override
            public void logException(final Throwable throwable, final String domain, final int skipFrames) {}

            @Override
            public void logUnhandledException(final Throwable throwable) {}

            @Override
            public void testCrash() {}

            @Override
            public void upload(final String summary, final String description,
                               final com.bugsee.library.contracts.options.IssueSeverity severity, final List<String> labels,
                               final boolean videoIncluded) {}

            @Override
            public void showReportDialog(final String summary, final String description,
                                         final com.bugsee.library.contracts.options.IssueSeverity severity,
                                         final java.util.ArrayList<String> labels) {}

            @Override
            public void notify(final String title, final String body, final com.bugsee.library.contracts.options.IssueSeverity severity,
                               final java.util.Map<String, String> fields, final boolean urgent) {}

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

        });
        ops.endpointSource = c -> null;
        final List<Outcome> answers = new ArrayList<>();
        ops.launch(org.mockito.Mockito.mock(android.content.Context.class), "token", "{\"com.bugsee.option.capture.crash-signals\":1}", answers::add);
        assertEquals(1, answers.size());
        assertTrue(answers.get(0).isOk());
    }

    @Test
    public void aRectangleWithMoreThanFourNumbersIsInvalid() {
        final WrapperRuntime runtime = TestSupport.runtime(new FakeEnv(), new FakeSdk());
        final BridgeOps ops = new BridgeOps(runtime, null, null);
        final Outcome outcome = ops.publishSecureRectangles(
                "{\"surface\":\"main\",\"page\":1,\"dpr\":1,\"viewportScale\":1,\"rects\":[[0,0,1,1,9]]}");
        assertEquals(Outcome.Reason.INVALID, outcome.reason);
    }

    // ---- channel bridge ----

    @Test
    public void aSourceOutsideTheByteRangeIsCustomNotWrapped() {
        assertEquals(com.bugsee.library.contracts.internal.LogSource.StdOut, ChannelBridge.mapSource(1L));
        assertEquals(com.bugsee.library.contracts.internal.LogSource.Custom, ChannelBridge.mapSource(257L));
        assertEquals(com.bugsee.library.contracts.internal.LogSource.Custom, ChannelBridge.mapSource(-255L));
    }

    @Test
    public void aZeroNetworkTimestampIsStampedFromTheSdkClock() {
        final FakeSdk sdk = new FakeSdk();
        final WrapperRuntime runtime = TestSupport.runtime(new FakeEnv(), sdk);
        final BugseeExchangeFactory factory = mock(BugseeExchangeFactory.class);
        when(factory.currentTimestamp()).thenReturn(777L);
        final NetworkEvent event = mock(NetworkEvent.class);
        when(factory.createNetworkEvent(anyLong(), any(), any(), any(), any(), any(), any(), any(), anyLong(), anyInt(),
                any(), anyInt(), any(), any(), any(), any())).thenReturn(event);
        final ChannelBridge bridge = new ChannelBridge(runtime.registry, () -> factory);
        runtime.registry.register(WrapperIdentity.initial());
        assertTrue(bridge.networkEvent("{\"stage\":\"complete\",\"timestamp\":0}").isOk());
        verify(factory).createNetworkEvent(eq(777L), any(), any(), any(), any(), any(), any(), any(), anyLong(), anyInt(),
                any(), anyInt(), any(), any(), any(), any());
    }

    // ---- bridge glue ----

    private static final class Call implements BridgeGlue.Call {
        final List<String> rejects = new ArrayList<>();
        int resolveWithCount;

        @Override
        public Object opt(final String key) {
            return null;
        }

        @Override
        public void resolve() {
        }

        @Override
        public void resolveWith(final Map<String, Object> result) {
            resolveWithCount++;
        }

        @Override
        public void rejectCode(final String code) {
            rejects.add(code);
        }
    }

    private static final class Host implements BridgeGlue.Host {
        int notified;

        @Override
        public void notifyListeners(final String event, final Map<String, Object> payload) {
            notified++;
        }

        @Override
        public boolean hasListeners(final String event) {
            return true;
        }
    }

    @Test
    public void destroyingTheGlueDetachesItFromTheHub() {
        final WrapperRuntime runtime = TestSupport.runtime(new FakeEnv(), new FakeSdk());
        final Host host = new Host();
        final BridgeGlue glue = new BridgeGlue(runtime, new BridgeOps(runtime, null, null), host);
        glue.onLoad();
        assertTrue(runtime.hub.dataRequest("d1", "vh", 1L, new DataRequestBroker.Placement(0, 0, 1.0, 1.0, 0.005, 0)));
        glue.onDestroy();
        assertFalse(runtime.hub.dataRequest("d2", "vh", 1L, new DataRequestBroker.Placement(0, 0, 1.0, 1.0, 0.005, 0)));
        assertEquals(1, host.notified);
    }

    @Test
    public void channelNowWithoutAChannelRejectsInsteadOfResolvingZero() {
        final WrapperRuntime runtime = TestSupport.runtime(new FakeEnv(), new FakeSdk());
        final BridgeGlue glue = new BridgeGlue(runtime,
                new BridgeOps(runtime, new ChannelBridge(runtime.registry, () -> null), null), new Host());
        final Call call = new Call();
        glue.channelNow(call);
        assertEquals(0, call.resolveWithCount);
        assertEquals(java.util.Collections.singletonList("bugsee.channelNow.unavailable"), call.rejects);
    }

    // ---- display environment ----

    private static final class Ui implements UiThread {
        @Override
        public boolean isCurrent() {
            return true;
        }

        @Override
        public void post(final Runnable task) {
            task.run();
        }

        @Override
        public long nowMs() {
            return 0;
        }
    }

    private static final class Fixture {
        final AndroidDisplayEnvironment env = new AndroidDisplayEnvironment(new Ui());
        final View view = mock(View.class);
        final ViewTreeObserver observer = mock(ViewTreeObserver.class);
        final Display display = mock(Display.class);
        final android.content.Context context = mock(android.content.Context.class);
        final android.hardware.display.DisplayManager displayManager = mock(android.hardware.display.DisplayManager.class);
        boolean attached = true;
        float density = 2.0f;
        int height = 2400;

        Fixture() {
            when(context.getSystemService(android.content.Context.DISPLAY_SERVICE)).thenReturn(displayManager);
            when(view.getContext()).thenReturn(context);
            when(observer.isAlive()).thenReturn(true);
            when(view.getViewTreeObserver()).thenReturn(observer);
            when(view.isAttachedToWindow()).thenAnswer(i -> attached);
            when(view.getDisplay()).thenReturn(display);
            when(display.getDisplayId()).thenReturn(3);
            doAnswer(i -> {
                final int[] out = i.getArgument(0);
                out[0] = 7;
                out[1] = 9;
                return null;
            }).when(view).getLocationOnScreen(any(int[].class));
            doAnswer(i -> {
                final DisplayMetrics m = i.getArgument(0);
                m.widthPixels = 1080;
                m.heightPixels = height;
                m.density = density;
                return null;
            }).when(display).getRealMetrics(any(DisplayMetrics.class));
        }
    }

    @Test
    public void bindingANullSurfaceOrViewIsIgnored() {
        final Fixture f = new Fixture();
        f.env.bindSurface(null, f.view);
        f.env.bindSurface("main", null);
        assertNull(f.env.surfaceSample("main"));
    }

    @Test
    public void aPreDrawOnAViewThatDetachedWithoutACallbackIsUnknown() {
        final Fixture f = new Fixture();
        f.env.bindSurface("main", f.view);
        assertNotNull(f.env.surfaceSample("main"));
        final ArgumentCaptor<ViewTreeObserver.OnPreDrawListener> pre = ArgumentCaptor.forClass(ViewTreeObserver.OnPreDrawListener.class);
        verify(f.observer).addOnPreDrawListener(pre.capture());
        f.attached = false;
        pre.getValue().onPreDraw();
        assertNull(f.env.surfaceSample("main"));
    }

    @Test
    public void aChangedDensityOrHeightRefreshesTheSample() {
        final Fixture f = new Fixture();
        f.env.bindSurface("main", f.view);
        final ArgumentCaptor<android.hardware.display.DisplayManager.DisplayListener> dl =
                ArgumentCaptor.forClass(android.hardware.display.DisplayManager.DisplayListener.class);
        verify(f.displayManager).registerDisplayListener(dl.capture(), any());
        f.density = 3.0f;
        f.height = 2000;
        dl.getValue().onDisplayChanged(3);
        final DisplayEnvironment.SurfaceSample s = f.env.surfaceSample("main");
        assertEquals(3.0, s.density, 1e-6);
        assertEquals(2000, s.height);
    }

    // ---- generated option table parity with the TypeScript registry ----

    @Test
    public void everyJavaOptionEntryMatchesTheTypeScriptRegistryInTypeAndEnumNames() throws Exception {
        final java.io.File json = new java.io.File(System.getProperty("bugsee.pluginDir"), "src/privacy/generated/options.json");
        final org.json.JSONArray options = new JSONObject(TestSupport.read(json)).getJSONObject("android").getJSONArray("options");
        final Map<String, JSONObject> byKey = new HashMap<>();
        for (int i = 0; i < options.length(); i++) {
            byKey.put(options.getJSONObject(i).getString("key"), options.getJSONObject(i));
        }
        for (final String[] entry : GeneratedOptions.ENTRIES) {
            final JSONObject ts = byKey.get(entry[0]);
            assertNotNull("known to the TypeScript registry: " + entry[0], ts);
            assertEquals(entry[0], ts.getString("type"), entry[1]);
            if ("enum".equals(entry[1])) {
                final java.util.Set<String> expected = new java.util.TreeSet<>();
                final java.util.Iterator<String> names = ts.getJSONObject("enum").getJSONObject("values").keys();
                while (names.hasNext()) {
                    expected.add(names.next());
                }
                assertEquals(entry[0], expected, new java.util.TreeSet<>(java.util.Arrays.asList(entry[2].split("\\|"))));
            }
        }
    }
}
