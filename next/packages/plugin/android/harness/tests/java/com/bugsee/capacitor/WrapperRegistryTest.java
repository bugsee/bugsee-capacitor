package com.bugsee.capacitor;

import com.bugsee.capacitor.TestSupport.FakeEnv;
import com.bugsee.capacitor.TestSupport.FakeSdk;
import com.bugsee.library.contracts.internal.BugseeWrapper;
import com.bugsee.library.contracts.internal.BugseeWrapperChannel;
import com.bugsee.library.contracts.reporting.Report;

import org.junit.Before;
import org.junit.Test;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNotSame;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

public class WrapperRegistryTest {
    private FakeSdk sdk;
    private WrapperRuntime runtime;

    @Before
    public void setUp() {
        sdk = new FakeSdk();
        runtime = TestSupport.runtime(new FakeEnv(), sdk);
    }

    @Test
    public void initialIdentityIsTypeAndVersionOnly() {
        assertTrue(runtime.registry.register(WrapperIdentity.initial()));
        final BugseeWrapper w = sdk.wrappers.get(0);
        assertEquals(WrapperIdentity.WRAPPER_TYPE, w.getWrapperType());
        assertEquals("capacitor", w.getWrapperType());
        assertEquals(WrapperIdentity.WRAPPER_VERSION, w.getWrapperVersion());
        assertEquals("unknown", w.getWrapperBuild());
        assertTrue(w.getContext().isEmpty());
    }

    @Test
    public void jsTypeAndVersionAreIgnoredMissingBuildIsUnknownAndNonStringContextIsDropped() {
        final BridgeOps ops = new BridgeOps(runtime, null, null);
        assertTrue(ops.setWrapperInfo(
                "{\"type\":\"evil\",\"version\":\"9.9.9\",\"context\":{\"a\":\"x\",\"n\":1,\"b\":true,\"z\":null,\"o\":{\"k\":\"v\"}}}").isOk());
        final BugseeWrapper w = sdk.wrappers.get(0);
        // A12: type and version are native constants; the JS values above are ignored.
        assertEquals(WrapperIdentity.WRAPPER_TYPE, w.getWrapperType());
        assertEquals(WrapperIdentity.WRAPPER_VERSION, w.getWrapperVersion());
        assertEquals("unknown", w.getWrapperBuild());
        final Map<String, String> expected = new HashMap<>();
        expected.put("a", "x");
        assertEquals(expected, w.getContext());
    }

    @Test
    public void everyRegistrationBuildsANewWrapperInstance() {
        runtime.registry.register(WrapperIdentity.initial());
        runtime.registry.register(new WrapperIdentity("capacitor", "1.2.3", "42", null));
        assertEquals(2, sdk.wrappers.size());
        assertNotSame(sdk.wrappers.get(0), sdk.wrappers.get(1));
        assertEquals("1.2.3", sdk.wrappers.get(1).getWrapperVersion());
    }

    @Test
    public void theLatestChannelReplacesTheStoredOne() {
        assertNull(runtime.registry.channel());
        runtime.registry.register(WrapperIdentity.initial());
        final BugseeWrapperChannel first = runtime.registry.channel();
        assertSame(sdk.channels.get(0), first);
        runtime.registry.register(new WrapperIdentity("capacitor", "1", "1", null));
        assertSame(sdk.channels.get(1), runtime.registry.channel());
        assertNotSame(first, runtime.registry.channel());
    }

    @Test
    public void forwardersUseTheLatestChannelNotTheFirst() {
        final ChannelBridge bridge = new ChannelBridge(runtime.registry, () -> null);
        runtime.registry.register(WrapperIdentity.initial());
        runtime.registry.register(new WrapperIdentity("capacitor", "1", "1", null));
        assertTrue(bridge.log("t", "m", 3, 98, -1).isOk());
        verify(sdk.channels.get(0), never()).log(any(), any(), any(), any(), org.mockito.ArgumentMatchers.anyLong());
        verify(sdk.channels.get(1)).log(any(), any(), any(), any(), org.mockito.ArgumentMatchers.anyLong());
    }

    @Test
    public void aChannelFromASupersededWrapperIsIgnored() {
        runtime.registry.register(WrapperIdentity.initial());
        final CapacitorWrapper old = (CapacitorWrapper) sdk.wrappers.get(0);
        runtime.registry.register(new WrapperIdentity("capacitor", "1", "1", null));
        final BugseeWrapperChannel latest = runtime.registry.channel();
        old.onWrapperChannelAvailable(mock(BugseeWrapperChannel.class));
        assertSame(latest, runtime.registry.channel());
    }

    @Test
    public void aThrowingSdkIsReportedAndKeepsTheLastChannel() {
        runtime.registry.register(WrapperIdentity.initial());
        final BugseeWrapperChannel kept = runtime.registry.channel();
        final CapacitorWrapper before = runtime.registry.currentWrapper();
        sdk.failWith = new IllegalStateException("do not leak this text");
        assertFalse(runtime.registry.register(new WrapperIdentity("capacitor", "2", "2", null)));
        assertSame(kept, runtime.registry.channel());
        assertSame(before, runtime.registry.currentWrapper());
    }

    @Test
    public void registrationsAreSerialisedByOneLock() throws Exception {
        final AtomicInteger inside = new AtomicInteger();
        final AtomicInteger maxInside = new AtomicInteger();
        final WrapperRegistry.Sink slow = wrapper -> {
            final int now = inside.incrementAndGet();
            maxInside.accumulateAndGet(now, Math::max);
            try {
                Thread.sleep(15);
            } catch (final InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            wrapper.onWrapperChannelAvailable(mock(BugseeWrapperChannel.class));
            inside.decrementAndGet();
        };
        final WrapperRegistry registry = new WrapperRuntime(new FakeEnv(), slow).registry;
        final CountDownLatch start = new CountDownLatch(1);
        final List<Thread> threads = new ArrayList<>();
        for (int i = 0; i < 8; i++) {
            final Thread t = new Thread(() -> {
                try {
                    start.await();
                } catch (final InterruptedException e) {
                    return;
                }
                registry.register(WrapperIdentity.initial());
            });
            threads.add(t);
            t.start();
        }
        start.countDown();
        for (final Thread t : threads) {
            t.join();
        }
        assertEquals(1, maxInside.get());
        assertNotNull(registry.channel());
    }

    // ---- lifecycle (A1, A11), report handlers, data requests through the wrapper object ---------------

    @Test
    public void lifecycleStripsThePrefixOnceAndForwardsUnknownNamesUnchanged() {
        final TestSupport.FakeEmitter emitter = new TestSupport.FakeEmitter();
        runtime.hub.setEmitter(emitter);
        runtime.hub.lifecycleListenerAttached(emitter);
        runtime.registry.register(WrapperIdentity.initial());
        final BugseeWrapper w = sdk.wrappers.get(0);
        w.onLifecycleEvent("com.bugsee.lifecycle.Launched", null);
        w.onLifecycleEvent("com.bugsee.lifecycle.com.bugsee.lifecycle.Odd", null);
        w.onLifecycleEvent("SomethingNew", null);
        w.onLifecycleEvent("com.bugsee.lifecycle.BeforeReportShown", "req-1");
        final Map<String, Object> map = new HashMap<>();
        map.put("k", 1);
        w.onLifecycleEvent("com.bugsee.lifecycle.X", map);
        assertEquals(java.util.Arrays.asList("Launched", "com.bugsee.lifecycle.Odd", "SomethingNew", "BeforeReportShown", "X"),
                emitter.lifecycleNames);
        assertNull(emitter.lifecycleData.get(0));
        assertEquals("\"req-1\"", emitter.lifecycleData.get(3));
        assertEquals("{\"k\":1}", emitter.lifecycleData.get(4));
    }

    @Test
    public void barePrefixIsForwardedUnchangedNotStrippedToEmpty() {
        assertEquals("com.bugsee.lifecycle.", LifecycleNames.strip("com.bugsee.lifecycle."));
        assertEquals("", LifecycleNames.strip(null));
        assertEquals("Launched", LifecycleNames.strip("com.bugsee.lifecycle.Launched"));
    }

    @Test
    public void nothingIsDeliveredUntilAListenerAttachesThenTheBufferDrainsInOrder() {
        final TestSupport.FakeEmitter emitter = new TestSupport.FakeEmitter();
        runtime.hub.setEmitter(emitter); // plugin load: an emitter exists, no JS listener yet
        runtime.registry.register(WrapperIdentity.initial());
        final BugseeWrapper w = sdk.wrappers.get(0);
        w.onLifecycleEvent("com.bugsee.lifecycle.Launching", null);
        w.onLifecycleEvent("com.bugsee.lifecycle.Launched", null);
        assertTrue("an emitter alone must not flush", emitter.lifecycleNames.isEmpty());
        runtime.hub.lifecycleListenerAttached(emitter);
        assertEquals(java.util.Arrays.asList("Launching", "Launched"), emitter.lifecycleNames);
        w.onLifecycleEvent("com.bugsee.lifecycle.Stopping", null);
        assertEquals(java.util.Arrays.asList("Launching", "Launched", "Stopping"), emitter.lifecycleNames);
    }

    @Test
    public void aLiveEventDuringTheDrainQueuesBehindTheBufferedOnes() {
        final EmitterHub hub = new EmitterHub();
        final List<String> seen = new ArrayList<>();
        final boolean[] injected = {false};
        final EmitterHub[] self = {hub};
        final EventEmitter emitter = new EventEmitter() {
            @Override
            public void emitLifecycle(final String name, final String dataJson, final long run) {
                seen.add(name);
                if (!injected[0]) {
                    injected[0] = true;
                    self[0].lifecycle("live", null); // arrives while the first buffered event is being delivered
                }
            }

            @Override
            public void emitDataRequest(final String id, final String type, final long emittedAt, final DataRequestBroker.Placement placement) {
            }

            @Override
            public boolean hasListeners(final String event) {
                return true;
            }
        };
        hub.setEmitter(emitter);
        hub.lifecycle("b1", null);
        hub.lifecycle("b2", null);
        hub.lifecycleListenerAttached(emitter);
        assertEquals(java.util.Arrays.asList("b1", "b2", "live"), seen);
    }

    @Test
    public void clearingTheEmitterMidDrainDoesNotLeaveTheHubListeningWithoutAnEmitter() {
        final EmitterHub hub = new EmitterHub();
        final List<String> first = new ArrayList<>();
        final EventEmitter[] self = new EventEmitter[1];
        self[0] = new EventEmitter() {
            @Override
            public void emitLifecycle(final String name, final String dataJson, final long run) {
                first.add(name);
                hub.clearEmitter(self[0]); // the plugin instance goes away while its buffer is draining
            }

            @Override
            public void emitDataRequest(final String id, final String type, final long emittedAt, final DataRequestBroker.Placement placement) {
            }

            @Override
            public boolean hasListeners(final String event) {
                return true;
            }
        };
        hub.setEmitter(self[0]);
        hub.lifecycle("b1", null);
        hub.lifecycle("b2", null);
        hub.lifecycleListenerAttached(self[0]);
        assertEquals(java.util.Collections.singletonList("b1"), first);
        // a live event now must buffer: nobody is attached, and nobody may receive it before JS attaches
        hub.lifecycle("live", null);
        final TestSupport.FakeEmitter next = new TestSupport.FakeEmitter();
        hub.setEmitter(next);
        assertTrue("the next plugin instance receives nothing before its JS listener attaches", next.lifecycleNames.isEmpty());
        hub.lifecycleListenerAttached(next);
        assertEquals(java.util.Arrays.asList("b2", "live"), next.lifecycleNames);
    }

    @Test
    public void replacingTheEmitterWithADifferentOneBuffersUntilItsOwnListenerAttaches() {
        final EmitterHub hub = new EmitterHub();
        final TestSupport.FakeEmitter a = new TestSupport.FakeEmitter();
        hub.setEmitter(a);
        hub.lifecycleListenerAttached(a); // A is now live
        hub.lifecycle("toA", null);
        assertEquals(java.util.Collections.singletonList("toA"), a.lifecycleNames);
        final TestSupport.FakeEmitter b = new TestSupport.FakeEmitter();
        hub.setEmitter(b); // a different plugin instance, JS listener not attached yet
        hub.lifecycle("early", null);
        assertTrue("B must receive nothing before its own listener attaches", b.lifecycleNames.isEmpty());
        hub.lifecycleListenerAttached(b);
        assertEquals(java.util.Collections.singletonList("early"), b.lifecycleNames);
    }

    @Test
    public void aLateAttachFromAReplacedEmitterDrainsNothingIntoTheNewOne() {
        final EmitterHub hub = new EmitterHub();
        final TestSupport.FakeEmitter a = new TestSupport.FakeEmitter();
        final TestSupport.FakeEmitter b = new TestSupport.FakeEmitter();
        hub.setEmitter(a);
        hub.setEmitter(b); // activity recreation: B replaced A before A's JS listener attached
        hub.lifecycle("e1", null);
        hub.lifecycleListenerAttached(a); // A's late addListener
        assertTrue("B has no JS listener yet: nothing may be sent to it", b.lifecycleNames.isEmpty());
        assertTrue(a.lifecycleNames.isEmpty());
        hub.lifecycle("e2", null);
        assertTrue("still buffering", b.lifecycleNames.isEmpty());
        hub.lifecycleListenerAttached(b);
        assertEquals(java.util.Arrays.asList("e1", "e2"), b.lifecycleNames);
    }

    @Test
    public void anAttachOfTheNewEmitterDuringTheOldDrainTakesOverTheDrainAndGoesLive() {
        final EmitterHub hub = new EmitterHub();
        final TestSupport.FakeEmitter b = new TestSupport.FakeEmitter();
        final List<String> toA = new ArrayList<>();
        final EventEmitter a = new EventEmitter() {
            @Override
            public void emitLifecycle(final String name, final String dataJson, final long run) {
                toA.add(name);
                if (toA.size() == 1) {
                    hub.setEmitter(b); // B replaces A while A drains ...
                    hub.lifecycleListenerAttached(b); // ... and B's listener attaches at once
                }
            }

            @Override
            public void emitDataRequest(final String id, final String type, final long emittedAt, final DataRequestBroker.Placement placement) {
            }

            @Override
            public boolean hasListeners(final String event) {
                return true;
            }
        };
        hub.setEmitter(a);
        hub.lifecycle("b1", null);
        hub.lifecycle("b2", null);
        hub.lifecycle("b3", null);
        hub.lifecycleListenerAttached(a);
        assertEquals(java.util.Collections.singletonList("b1"), toA);
        assertEquals("B receives the rest, in order", java.util.Arrays.asList("b2", "b3"), b.lifecycleNames);
        hub.lifecycle("live", null);
        assertEquals("and B is live afterwards", java.util.Arrays.asList("b2", "b3", "live"), b.lifecycleNames);
    }

    @Test
    public void lifecycleBufferIsBoundedAndKeepsTheNewest() {
        final EmitterHub hub = new EmitterHub();
        for (int i = 0; i < EmitterHub.MAX_BUFFERED_LIFECYCLE + 10; i++) {
            hub.lifecycle("e" + i, null);
        }
        final TestSupport.FakeEmitter emitter = new TestSupport.FakeEmitter();
        hub.setEmitter(emitter);
        hub.lifecycleListenerAttached(emitter);
        assertEquals(EmitterHub.MAX_BUFFERED_LIFECYCLE, emitter.lifecycleNames.size());
        assertEquals("e10", emitter.lifecycleNames.get(0));
    }

    @Test
    public void statusIsTheLastTransitionRecordedEvenWithNoListener() {
        assertEquals("unknown", runtime.hub.status());
        runtime.registry.register(WrapperIdentity.initial());
        final BugseeWrapper w = sdk.wrappers.get(0);
        w.onLifecycleEvent("com.bugsee.lifecycle.Launching", null);
        assertEquals("launching", runtime.hub.status());
        w.onLifecycleEvent("com.bugsee.lifecycle.Launched", null);
        assertEquals("launched", runtime.hub.status());
        w.onLifecycleEvent("com.bugsee.lifecycle.BlackoutStarted", null); // not a transition
        assertEquals("launched", runtime.hub.status());
        w.onLifecycleEvent("com.bugsee.lifecycle.Stopping", null);
        assertEquals("stopping", runtime.hub.status());
        w.onLifecycleEvent("com.bugsee.lifecycle.Stopped", null);
        assertEquals("stopped", runtime.hub.status());
        w.onLifecycleEvent("com.bugsee.lifecycle.RelaunchedAfterCrash", null);
        assertEquals("stopped", runtime.hub.status());
    }

    @Test
    public void eachEventCarriesTheRunCounterAndLaunchingCountsItself() {
        runtime.registry.register(WrapperIdentity.initial());
        final BugseeWrapper w = sdk.wrappers.get(0);
        final TestSupport.FakeEmitter emitter = new TestSupport.FakeEmitter();
        runtime.hub.setEmitter(emitter);
        runtime.hub.lifecycleListenerAttached(emitter);
        assertEquals(0L, runtime.hub.run());
        for (final String n : new String[] {"Launching", "Launched", "AfterReportShown", "Stopping", "Stopped", "Launching", "Launched"}) {
            w.onLifecycleEvent("com.bugsee.lifecycle." + n, null);
        }
        assertEquals(java.util.Arrays.asList(1L, 1L, 1L, 1L, 1L, 2L, 2L), emitter.lifecycleRuns);
        assertEquals(2L, runtime.hub.run());
    }

    @Test
    public void statusAndRunAreReadAsOnePair() {
        runtime.registry.register(WrapperIdentity.initial());
        final BugseeWrapper w = sdk.wrappers.get(0);
        assertEquals("unknown", runtime.hub.statusAndRun()[0]);
        assertEquals(0L, runtime.hub.statusAndRun()[1]);
        w.onLifecycleEvent("com.bugsee.lifecycle.Launching", null);
        w.onLifecycleEvent("com.bugsee.lifecycle.Stopped", null);
        w.onLifecycleEvent("com.bugsee.lifecycle.Launching", null);
        assertEquals("launching", runtime.hub.statusAndRun()[0]);
        assertEquals(2L, runtime.hub.statusAndRun()[1]);
    }

    @Test
    public void aBufferedEventKeepsTheRunItWasSeenIn() {
        runtime.registry.register(WrapperIdentity.initial());
        final BugseeWrapper w = sdk.wrappers.get(0);
        w.onLifecycleEvent("com.bugsee.lifecycle.Launching", null);
        w.onLifecycleEvent("com.bugsee.lifecycle.Stopped", null);
        w.onLifecycleEvent("com.bugsee.lifecycle.Launching", null);
        final TestSupport.FakeEmitter emitter = new TestSupport.FakeEmitter();
        runtime.hub.setEmitter(emitter);
        runtime.hub.lifecycleListenerAttached(emitter);
        assertEquals(java.util.Arrays.asList(1L, 1L, 2L), emitter.lifecycleRuns);
    }

    @Test
    public void aThrowingEmitterNeverReachesTheSdk() {
        final TestSupport.FakeEmitter emitter = new TestSupport.FakeEmitter() {
            @Override
            public void emitLifecycle(final String name, final String dataJson, final long run) {
                throw new IllegalStateException("x");
            }
        };
        emitter.throwOnRequest = true;
        runtime.hub.setEmitter(emitter);
        runtime.hub.lifecycleListenerAttached(emitter);
        runtime.registry.register(WrapperIdentity.initial());
        sdk.wrappers.get(0).onLifecycleEvent("com.bugsee.lifecycle.Launched", null); // must not throw
    }

    @Test
    public void reportHandlersAlwaysCompleteAndEditNothing() {
        runtime.registry.register(WrapperIdentity.initial());
        final BugseeWrapper w = sdk.wrappers.get(0);
        final Report report = mock(Report.class);
        for (final boolean terminating : new boolean[] {false, true}) {
            final AtomicInteger before = new AtomicInteger();
            final AtomicInteger after = new AtomicInteger();
            w.onBeforeReportCreated(report, terminating, before::incrementAndGet);
            w.onAfterReportCreated(report, terminating, after::incrementAndGet);
            assertEquals(1, before.get());
            assertEquals(1, after.get());
        }
        org.mockito.Mockito.verifyNoInteractions(report);
        // A completion that throws must not escape either.
        w.onBeforeReportCreated(report, false, () -> {
            throw new IllegalStateException("x");
        });
    }

    @Test
    public void requestDataNeverThrowsAndAlwaysAnswers() {
        runtime.registry.register(WrapperIdentity.initial());
        final List<String> answers = new ArrayList<>();
        sdk.wrappers.get(0).requestData("unknown-type", answers::add);
        sdk.wrappers.get(0).requestData("vh", answers::add); // no emitter attached
        assertEquals(java.util.Arrays.asList((String) null, null), answers);
        verify(sdk.channels.get(0), never()).addBreadcrumb(any(), anyBoolean());
    }
}
