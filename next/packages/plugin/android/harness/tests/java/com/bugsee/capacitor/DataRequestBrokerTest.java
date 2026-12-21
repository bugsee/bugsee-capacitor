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
        final DataRequestBroker broker = new DataRequestBroker(hub);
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
        final DataRequestBroker broker = new DataRequestBroker(hub, 5_000);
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
        final DataRequestBroker broker = new DataRequestBroker(hub, 5_000);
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
        final DataRequestBroker broker = new DataRequestBroker(hub, 5_000);
        final List<String> answers = new ArrayList<>();
        broker.request("vh", answers::add);
        assertEquals(1, answers.size());
        assertNull(answers.get(0));
        assertTrue(emitter.requests.isEmpty());
        assertEquals(0, broker.pendingCount());
    }

    @Test
    public void noJsMeansNullRightAway() {
        final DataRequestBroker broker = new DataRequestBroker(new EmitterHub(), 5_000);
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
        final DataRequestBroker broker = new DataRequestBroker(hub, 5_000);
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
        final DataRequestBroker broker = new DataRequestBroker(hub, 40);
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
        final DataRequestBroker broker = new DataRequestBroker(hub, 5_000);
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
        final DataRequestBroker broker = new DataRequestBroker(hub, 60_000);
        final List<String> answers = new ArrayList<>();
        for (int i = 0; i < DataRequestBroker.MAX_PENDING; i++) {
            broker.request("vh", answers::add);
        }
        assertTrue(answers.isEmpty());
        broker.request("vh", answers::add);
        assertEquals(1, answers.size());
        assertNull(answers.get(0));
    }
}
