package com.bugsee.capacitor;

import com.bugsee.library.contracts.internal.DataRequestTypes;

import org.junit.Test;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public class DataRequestBrokerTest {
    private static final class Recording extends TestSupport.FakeEmitter {
    }

    @Test
    public void deadlineIsInsideTheSdksBudget() {
        assertEquals(450L, DataRequestBroker.DEADLINE_MS);
        assertTrue(DataRequestBroker.DEADLINE_MS < DataRequestTypes.VIEW_HIERARCHY_TIMEOUT_MS);
    }

    @Test
    public void unknownTypeIsAnsweredNullWithoutInvolvingJs() {
        final EmitterHub hub = new EmitterHub();
        final Recording emitter = new Recording();
        hub.setEmitter(emitter);
        final DataRequestBroker broker = new DataRequestBroker(hub, TestSupport.PLACED);
        final List<String> answers = new ArrayList<>();
        broker.request("something-else", answers::add);
        broker.request(null, answers::add);
        assertEquals(2, answers.size());
        assertNull(answers.get(0));
        assertTrue(emitter.requests.isEmpty());
        assertEquals(0, broker.pendingCount());
    }

    @Test
    public void viewHierarchyGoesToJsAndTheReplyIsReturned() {
        final EmitterHub hub = new EmitterHub();
        final Recording emitter = new Recording();
        hub.setEmitter(emitter);
        final DataRequestBroker broker = new DataRequestBroker(hub, TestSupport.PLACED, 5_000);
        final List<String> answers = new ArrayList<>();
        broker.request(DataRequestTypes.VIEW_HIERARCHY, answers::add);
        assertEquals(1, emitter.requests.size());
        assertEquals("vh", emitter.requests.get(0)[1]);
        assertTrue("never answers before JS or the deadline", answers.isEmpty());
        broker.reply(emitter.requests.get(0)[0], true, "{\"tree\":1}");
        assertEquals(java.util.Collections.singletonList("{\"tree\":1}"), answers);
        broker.reply(emitter.requests.get(0)[0], true, "again"); // a second reply is discarded
        assertEquals(1, answers.size());
    }

    @Test
    public void hasPayloadFalseIsTheNullAnswer() {
        final EmitterHub hub = new EmitterHub();
        final Recording emitter = new Recording();
        hub.setEmitter(emitter);
        final DataRequestBroker broker = new DataRequestBroker(hub, TestSupport.PLACED, 5_000);
        final List<String> answers = new ArrayList<>();
        broker.request("vh", answers::add);
        broker.reply(emitter.requests.get(0)[0], false, "ignored payload");
        assertEquals(1, answers.size());
        assertNull(answers.get(0));
    }

    @Test
    public void noJsListenerMeansNullRightAwayAndNothingIsEmitted() {
        final EmitterHub hub = new EmitterHub();
        final Recording emitter = new Recording();
        emitter.listening = false;
        hub.setEmitter(emitter);
        final DataRequestBroker broker = new DataRequestBroker(hub, TestSupport.PLACED, 5_000);
        final List<String> answers = new ArrayList<>();
        broker.request("vh", answers::add);
        assertEquals(1, answers.size());
        assertNull(answers.get(0));
        assertTrue(emitter.requests.isEmpty());
        assertEquals(0, broker.pendingCount());
    }

    @Test
    public void noJsMeansNullRightAway() {
        final DataRequestBroker broker = new DataRequestBroker(new EmitterHub(), TestSupport.PLACED, 5_000);
        final List<String> answers = new ArrayList<>();
        broker.request("vh", answers::add);
        assertEquals(1, answers.size());
        assertNull(answers.get(0));
        assertEquals(0, broker.pendingCount());
    }

    @Test
    public void aThrowingEmitterGivesNull() {
        final EmitterHub hub = new EmitterHub();
        final Recording emitter = new Recording();
        emitter.throwOnRequest = true;
        hub.setEmitter(emitter);
        final DataRequestBroker broker = new DataRequestBroker(hub, TestSupport.PLACED, 5_000);
        final List<String> answers = new ArrayList<>();
        broker.request("vh", answers::add);
        assertEquals(1, answers.size());
        assertNull(answers.get(0));
    }

    @Test
    public void theDeadlineAnswersNullOffTheCallingThreadAndALateReplyIsDiscarded() throws Exception {
        final EmitterHub hub = new EmitterHub();
        final Recording emitter = new Recording();
        hub.setEmitter(emitter);
        final DataRequestBroker broker = new DataRequestBroker(hub, TestSupport.PLACED, 40);
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicInteger calls = new AtomicInteger();
        final AtomicReference<String> value = new AtomicReference<>("sentinel");
        final AtomicReference<Thread> thread = new AtomicReference<>();
        broker.request("vh", answer -> {
            calls.incrementAndGet();
            value.set(answer);
            thread.set(Thread.currentThread());
            latch.countDown();
        });
        assertTrue(latch.await(5, TimeUnit.SECONDS));
        assertNull(value.get());
        assertNotEquals(Thread.currentThread(), thread.get());
        broker.reply(emitter.requests.get(0)[0], true, "late");
        Thread.sleep(30);
        assertEquals("answered exactly once", 1, calls.get());
        assertEquals(0, broker.pendingCount());
    }

    @Test
    public void aThrowingCallbackNeverEscapes() {
        final EmitterHub hub = new EmitterHub();
        final DataRequestBroker broker = new DataRequestBroker(hub, TestSupport.PLACED, 5_000);
        broker.request("nope", answer -> {
            throw new IllegalStateException("x");
        });
        broker.request("vh", answer -> {
            throw new IllegalStateException("x");
        });
    }

    @Test
    public void pendingRequestsAreBounded() {
        final EmitterHub hub = new EmitterHub();
        hub.setEmitter(new Recording());
        final DataRequestBroker broker = new DataRequestBroker(hub, TestSupport.PLACED, 60_000);
        final List<String> answers = new ArrayList<>();
        for (int i = 0; i < DataRequestBroker.MAX_PENDING; i++) {
            broker.request("vh", answers::add);
        }
        assertTrue(answers.isEmpty());
        broker.request("vh", answers::add);
        assertEquals(1, answers.size());
        assertNull(answers.get(0));
    }

    @Test
    public void concurrentRequestsCannotOvershootTheCapAndEveryOneIsAnsweredOnceOrWaits() throws Exception {
        final EmitterHub hub = new EmitterHub();
        final AtomicInteger emitted = new AtomicInteger();
        // Thread-safe on purpose: up to 32 threads emit at once (the shared recording emitter keeps plain lists).
        hub.setEmitter(new TestSupport.FakeEmitter() {
            @Override
            public void emitDataRequest(final String id, final String type, final long at, final DataRequestBroker.Placement placement) {
                emitted.incrementAndGet();
            }
        });
        final DataRequestBroker broker = new DataRequestBroker(hub, TestSupport.PLACED, 60_000);
        final int threads = 64;
        final CountDownLatch go = new CountDownLatch(1);
        final CountDownLatch done = new CountDownLatch(threads);
        final AtomicInteger answeredNull = new AtomicInteger();
        final AtomicInteger answeredWithData = new AtomicInteger();
        for (int i = 0; i < threads; i++) {
            new Thread(() -> {
                try {
                    go.await();
                    broker.request("vh", answer -> (answer == null ? answeredNull : answeredWithData).incrementAndGet());
                } catch (final InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                } finally {
                    done.countDown();
                }
            }).start();
        }
        go.countDown();
        assertTrue(done.await(20, TimeUnit.SECONDS));
        assertEquals(DataRequestBroker.MAX_PENDING, broker.pendingCount());
        assertEquals(threads - DataRequestBroker.MAX_PENDING, answeredNull.get());
        assertEquals(DataRequestBroker.MAX_PENDING, emitted.get());
        assertEquals("the over-cap answer is always null", 0, answeredWithData.get());
    }

    // ---- A41: emission time and placement ----

    @Test
    public void theEventCarriesTheWallClockAtRequestTimeAndThePlacement() {
        final EmitterHub hub = new EmitterHub();
        final Recording emitter = new Recording();
        hub.setEmitter(emitter);
        final DataRequestBroker broker = new DataRequestBroker(hub, TestSupport.PLACED, 5_000, () -> 1_760_000_000_000L);
        broker.request("vh", answer -> { });
        assertEquals(1, emitter.requests.size());
        assertEquals(java.util.Collections.singletonList(1_760_000_000_000L), emitter.emittedAt);
        final DataRequestBroker.Placement p = emitter.placements.get(0);
        assertEquals(3, p.originX);
        assertEquals(7, p.originY);
        assertEquals(1.0, p.unit, 0.0);
        assertEquals(2.0, p.density, 0.0);
        assertEquals(0.005, p.tolerance, 0.0);
        assertEquals(0, p.decimals);
    }

    @Test
    public void aReplyAfterThePageGenerationMovedIsAnsweredNull() {
        final EmitterHub hub = new EmitterHub();
        final Recording emitter = new Recording();
        hub.setEmitter(emitter);
        final AtomicInteger page = new AtomicInteger(4);
        final DataRequestBroker broker = new DataRequestBroker(hub, TestSupport.PLACED, 5_000, System::currentTimeMillis, page::get);
        final List<String> answers = new ArrayList<>();
        broker.request("vh", answers::add);
        page.incrementAndGet(); // a new page start, or a replaced web view's first one: the placement is from the earlier one
        broker.reply(emitter.requests.get(0)[0], true, "{\"tree\":1}");
        assertEquals(1, answers.size());
        assertNull(answers.get(0));
        assertEquals(0, broker.pendingCount());
    }

    @Test
    public void aSlowGenerationReadAtReplyTimeCannotKeepTheDeadlineFromAnswering() throws Exception {
        final EmitterHub hub = new EmitterHub();
        final Recording emitter = new Recording();
        hub.setEmitter(emitter);
        final AtomicInteger reads = new AtomicInteger();
        final CountDownLatch blocked = new CountDownLatch(1);
        final CountDownLatch release = new CountDownLatch(1);
        final DataRequestBroker broker = new DataRequestBroker(hub, TestSupport.PLACED, 1_500, System::currentTimeMillis, () -> {
            if (reads.incrementAndGet() > 1) {
                blocked.countDown();
                try {
                    release.await(10, TimeUnit.SECONDS);
                } catch (final InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
            return 3;
        });
        final List<String> answers = Collections.synchronizedList(new ArrayList<String>());
        broker.request("vh", answers::add);
        final String id = emitter.requests.get(0)[0];
        final Thread replier = new Thread(() -> broker.reply(id, true, "{}"));
        replier.start();
        assertTrue(blocked.await(5, TimeUnit.SECONDS)); // the reply is inside its (slow) generation read, the id not yet claimed
        final long until = System.currentTimeMillis() + 5_000;
        while (answers.isEmpty() && System.currentTimeMillis() < until) {
            Thread.sleep(10);
        }
        assertEquals("the deadline answered while the read waited", 1, answers.size());
        assertNull(answers.get(0));
        release.countDown();
        replier.join(5_000);
        assertEquals("the late reply is discarded", 1, answers.size());
    }

    @Test
    public void aReplyInTheSamePageGenerationIsReturned() {
        final EmitterHub hub = new EmitterHub();
        final Recording emitter = new Recording();
        hub.setEmitter(emitter);
        final AtomicInteger page = new AtomicInteger(4);
        final DataRequestBroker broker = new DataRequestBroker(hub, TestSupport.PLACED, 5_000, System::currentTimeMillis, page::get);
        final List<String> answers = new ArrayList<>();
        broker.request("vh", answers::add);
        broker.reply(emitter.requests.get(0)[0], true, "{\"tree\":1}");
        assertEquals(Collections.singletonList("{\"tree\":1}"), answers);
    }

    @Test
    public void aPageChangeBetweenTheGenerationReadAndThePlacementIsSeenAtReplyTime() {
        final EmitterHub hub = new EmitterHub();
        final Recording emitter = new Recording();
        hub.setEmitter(emitter);
        final AtomicInteger page = new AtomicInteger(1);
        // The sample is the slow step and the page changes during it: the generation was read first, so the reply is dropped.
        final DataRequestBroker broker = new DataRequestBroker(hub, () -> {
            page.incrementAndGet();
            return TestSupport.PLACED.current();
        }, 5_000, System::currentTimeMillis, page::get);
        final List<String> answers = new ArrayList<>();
        broker.request("vh", answers::add);
        broker.reply(emitter.requests.get(0)[0], true, "{}");
        assertEquals(1, answers.size());
        assertNull(answers.get(0));
    }

    @Test
    public void aPageSourceThatThrowsFailsClosed() {
        final EmitterHub hub = new EmitterHub();
        final Recording emitter = new Recording();
        hub.setEmitter(emitter);
        final DataRequestBroker broker = new DataRequestBroker(hub, TestSupport.PLACED, 5_000, System::currentTimeMillis, () -> {
            throw new IllegalStateException("x");
        });
        final List<String> answers = new ArrayList<>();
        broker.request("vh", answers::add);
        assertEquals("answered null at once, JS is not asked", 1, answers.size());
        assertNull(answers.get(0));
        assertTrue(emitter.requests.isEmpty());
        assertEquals(0, broker.pendingCount());
    }

    @Test
    public void aPageSourceThatThrowsOnlyAtReplyTimeFailsClosed() {
        final EmitterHub hub = new EmitterHub();
        final Recording emitter = new Recording();
        hub.setEmitter(emitter);
        final AtomicInteger reads = new AtomicInteger();
        final DataRequestBroker broker = new DataRequestBroker(hub, TestSupport.PLACED, 5_000, System::currentTimeMillis, () -> {
            if (reads.incrementAndGet() > 1) {
                throw new IllegalStateException("x");
            }
            return 3;
        });
        final List<String> answers = new ArrayList<>();
        broker.request("vh", answers::add);
        broker.reply(emitter.requests.get(0)[0], true, "{}");
        assertEquals(1, answers.size());
        assertNull(answers.get(0));
    }

    @Test
    public void theClockIsReadBeforeThePlacementIsLookedUp() {
        final EmitterHub hub = new EmitterHub();
        final Recording emitter = new Recording();
        hub.setEmitter(emitter);
        final java.util.concurrent.atomic.AtomicLong now = new java.util.concurrent.atomic.AtomicLong(1_000L);
        // Taking the sample is the slow part: it moves the clock on.
        final DataRequestBroker broker = new DataRequestBroker(hub, () -> {
            now.set(9_999L);
            return TestSupport.PLACED.current();
        }, 5_000, now::get);
        broker.request("vh", answer -> { });
        assertEquals(java.util.Collections.singletonList(1_000L), emitter.emittedAt);
    }

    @Test
    public void withNoPlacementTheSdkIsAnsweredNullAtOnceAndNothingIsEmittedOrKept() {
        final EmitterHub hub = new EmitterHub();
        final Recording emitter = new Recording();
        hub.setEmitter(emitter);
        final DataRequestBroker broker = new DataRequestBroker(hub, () -> null, 5_000);
        final List<String> answers = new ArrayList<>();
        broker.request("vh", answers::add);
        assertEquals(1, answers.size());
        assertNull(answers.get(0));
        assertTrue(emitter.requests.isEmpty());
        assertEquals(0, broker.pendingCount());
    }

    @Test
    public void aPlacementSourceThatThrowsGivesNull() {
        final EmitterHub hub = new EmitterHub();
        final Recording emitter = new Recording();
        hub.setEmitter(emitter);
        final DataRequestBroker broker = new DataRequestBroker(hub, () -> {
            throw new IllegalStateException("x");
        }, 5_000);
        final List<String> answers = new ArrayList<>();
        broker.request("vh", answers::add);
        assertEquals(1, answers.size());
        assertNull(answers.get(0));
        assertTrue(emitter.requests.isEmpty());
    }

    @Test
    public void anUnknownTypeNeverAsksForThePlacement() {
        final int[] asked = {0};
        final EmitterHub hub = new EmitterHub();
        final Recording emitter = new Recording(); // listening, so only the type check can stop the request
        hub.setEmitter(emitter);
        final DataRequestBroker broker = new DataRequestBroker(hub, () -> {
            asked[0]++;
            return null;
        }, 5_000);
        final List<String> answers = new ArrayList<>();
        broker.request("other", answers::add);
        assertEquals(0, asked[0]);
        assertEquals(Collections.singletonList(null), answers);
        assertTrue(emitter.requests.isEmpty());
    }

    @Test
    public void theMainSurfacesLatestSampleIsThePlacementInPhysicalPixels() {
        final TestSupport.FakeEnv env = new TestSupport.FakeEnv();
        env.origin(12, 34);
        env.density(2.75);
        final DataRequestBroker.Placement p = DataRequestBroker.mainSurface(env).current();
        assertEquals(12, p.originX);
        assertEquals(34, p.originY);
        assertEquals("physical pixels: one unit per device pixel", 1.0, p.unit, 0.0);
        assertEquals(2.75, p.density, 0.0);
        assertEquals("the same tolerance as the secure rectangles", SecureRectangleStore.DENSITY_TOLERANCE, p.tolerance, 0.0);
        assertEquals(0, p.decimals);
        assertTrue("every placement asks for a fresh sample", env.resampleRequests > 0);
    }

    @Test
    public void thePlacementIsOnlyTheMainSurfacesAndNullWhenItIsUnknownOrUnreadable() {
        final TestSupport.FakeEnv env = new TestSupport.FakeEnv();
        env.perSurface.put("main", null);
        env.perSurface.put("other", new DisplayEnvironment.SurfaceSample(1, 1, 0, 10, 10, 2.0));
        assertNull("main unbound or never sampled", DataRequestBroker.mainSurface(env).current());
        env.perSurface.put("main", new DisplayEnvironment.SurfaceSample(5, 6, 0, 10, 10, 2.0));
        assertEquals(5, DataRequestBroker.mainSurface(env).current().originX);
        for (final double bad : new double[] {0.0, -1.0, Double.NaN, Double.POSITIVE_INFINITY}) {
            env.perSurface.put("main", new DisplayEnvironment.SurfaceSample(5, 6, 0, 10, 10, bad));
            assertNull("density " + bad, DataRequestBroker.mainSurface(env).current());
        }
        // The secure rectangles' usability test: a display with no size is no placement either.
        env.perSurface.put("main", new DisplayEnvironment.SurfaceSample(5, 6, 0, 0, 10, 2.0));
        assertNull("zero display width", DataRequestBroker.mainSurface(env).current());
        env.perSurface.put("main", new DisplayEnvironment.SurfaceSample(5, 6, 0, 10, -1, 2.0));
        assertNull("negative height", DataRequestBroker.mainSurface(env).current());
        env.perSurface.remove("main");
        env.throwOnSample = true;
        assertNull(DataRequestBroker.mainSurface(env).current());
    }

    @Test
    public void withNoListenerNothingIsSampledAndTheSdkIsAnsweredAtOnce() {
        final TestSupport.FakeEnv env = new TestSupport.FakeEnv();
        env.origin(1, 2);
        env.density(2.0);
        final WrapperRuntime runtime = new WrapperRuntime(env, wrapper -> { });
        final Recording emitter = new Recording();
        emitter.listening = false;
        runtime.hub.setEmitter(emitter);
        final int before = env.resampleRequests;
        final List<String> answers = new ArrayList<>();
        runtime.data.request("vh", answers::add);
        assertEquals(java.util.Collections.singletonList(null), answers);
        assertEquals("no resample for a request nobody can answer", before, env.resampleRequests);
        assertTrue(emitter.requests.isEmpty());
    }

    @Test
    public void theRuntimeIsPlacedByItsEnvironmentsMainSurface() {
        final TestSupport.FakeEnv env = new TestSupport.FakeEnv();
        env.origin(12, 34);
        env.density(2.75);
        final WrapperRuntime runtime = new WrapperRuntime(env, wrapper -> { });
        final Recording emitter = new Recording();
        runtime.hub.setEmitter(emitter);
        runtime.data.request("vh", answer -> { });
        assertEquals(1, emitter.requests.size());
        final DataRequestBroker.Placement p = emitter.placements.get(0);
        assertEquals(12, p.originX);
        assertEquals(34, p.originY);
        assertEquals(2.75, p.density, 0.0);
        env.perSurface.put("main", null);
        final List<String> answers = new ArrayList<>();
        runtime.data.request("vh", answers::add);
        assertEquals("no sample for main: answered null at once", java.util.Collections.singletonList(null), answers);
        assertEquals(1, emitter.requests.size());
    }

    @Test
    public void theRuntimeBindsTheBrokerToTheStoresPageGeneration() {
        final TestSupport.FakeEnv env = new TestSupport.FakeEnv();
        env.origin(1, 2);
        env.density(2.0);
        final WrapperRuntime runtime = new WrapperRuntime(env, wrapper -> { });
        final Recording emitter = new Recording();
        runtime.hub.setEmitter(emitter);
        final List<String> answers = new ArrayList<>();
        runtime.data.request("vh", answers::add);
        runtime.secure.startNewPage(); // a page start
        runtime.data.reply(emitter.requests.get(0)[0], true, "{}");
        assertEquals(java.util.Collections.singletonList(null), answers);
    }
}
