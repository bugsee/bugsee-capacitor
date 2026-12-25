package com.bugsee.capacitor;

import com.bugsee.capacitor.TestSupport.FakeEnv;
import com.bugsee.capacitor.TestSupport.FakeSdk;
import com.bugsee.library.contracts.performance.Span;
import com.bugsee.library.contracts.performance.SpanStatus;
import com.bugsee.library.contracts.performance.Transaction;

import org.junit.Before;
import org.junit.Test;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

/** Performance spans (A40) on the Android side: validation, the handle table and its limit, stale handles, release. No SDK is launched. */
public class SpanBridgeTest {
    /** A span the way the SDK behaves: a parent's finish cancels the children still open. */
    private static final class FakeSpan implements Transaction {
        final List<String> calls = new ArrayList<>();
        final List<FakeSpan> children = new ArrayList<>();
        final Map<String, Object> attributes = new LinkedHashMap<>();
        boolean finished;
        SpanStatus status = SpanStatus.OK;
        boolean throwOnCall;
        boolean noChild;
        Runnable onChild;
        boolean childrenBornFinished;
        boolean throwOnGetter;
        boolean throwOnIsFinished;
        boolean childrenThrowOnGetter;
        final String id;
        final boolean sampled;

        FakeSpan(final String id, final boolean sampled) {
            this.id = id;
            this.sampled = sampled;
        }

        private void guard(final String call) {
            calls.add(call);
            if (throwOnCall) {
                throw new IllegalStateException("native text /private/path");
            }
        }

        @Override public Span setName(final String name) { guard("setName:" + name); return this; }
        @Override public Span setDescription(final String description) { guard("setDescription:" + description); return this; }
        @Override public Span setAttribute(final String name, final Object value) {
            guard("setAttribute:" + name + "=" + value + ":" + value.getClass().getSimpleName());
            attributes.put(name, value);
            return this;
        }
        @Override public Span setStatus(final SpanStatus s) { guard("setStatus:" + s); status = s; return this; }
        @Override public Span startChildSpan(final String operation) { guard("startChildSpan:" + operation); return child(); }
        @Override public Span startChildSpan(final String operation, final String description) {
            guard("startChildSpan:" + operation + "|" + description);
            return child();
        }
        private Span child() {
            if (onChild != null) {
                onChild.run();
            }
            if (noChild) {
                return null;
            }
            final FakeSpan c = new FakeSpan(id + "." + children.size(), false);
            c.finished = childrenBornFinished;
            c.throwOnGetter = childrenThrowOnGetter;
            children.add(c);
            return c;
        }
        @Override public String getSpanId() {
            if (throwOnGetter) {
                throw new IllegalStateException("native text /private/path");
            }
            return id;
        }
        @Override public String getTraceId() { return "trace-" + id.split("\\.")[0]; }
        @Override public SpanStatus getStatus() { return status; }
        @Override public String getOperation() { return "op"; }
        @Override public String getDescription() { return null; }
        @Override public Map<String, Object> getAttributes() { return attributes; }
        @Override public boolean isFinished() {
            if (throwOnIsFinished) {
                throw new IllegalStateException("native text /private/path");
            }
            return finished;
        }
        @Override public void finish() { guard("finish"); end(null); }
        @Override public void finish(final SpanStatus s) { guard("finish:" + s); end(s); }
        private void end(final SpanStatus s) {
            finished = true;
            if (s != null) {
                status = s;
            }
            for (final FakeSpan c : children) {
                if (!c.finished) {
                    c.end(SpanStatus.CANCELLED);
                }
            }
        }
        @Override public String getName() { return "tx"; }
        @Override public boolean isSampled() { return sampled; }
    }

    private WrapperRuntime runtime;
    private BridgeOps.SdkPort sdk;
    private BridgeOps ops;
    private SpanBridge spans;
    private final List<FakeSpan> started = new ArrayList<>();
    private final List<String> startArgs = new ArrayList<>();
    private Map<String, Object> lastAttributes;
    private boolean sdkGivesNoSpan;
    private boolean sdkSpanBornFinished;
    private boolean sdkThrows;
    private boolean sdkSpanGetterThrows;
    private boolean sdkSpanIsFinishedThrows;
    private int nextId = 1;
    private final Object owner = new Object();

    @Before
    public void setUp() {
        runtime = TestSupport.runtime(new FakeEnv(), new FakeSdk());
        sdk = mock(BridgeOps.SdkPort.class);
        doAnswer(inv -> {
            if (sdkThrows) {
                throw new IllegalStateException("native text /private/path");
            }
            startArgs.add(inv.getArgument(0) + "|" + inv.getArgument(1));
            lastAttributes = inv.getArgument(2);
            if (sdkGivesNoSpan) {
                return null;
            }
            final FakeSpan span = new FakeSpan("s" + nextId++, true);
            span.finished = sdkSpanBornFinished;
            span.throwOnGetter = sdkSpanGetterThrows;
            span.throwOnIsFinished = sdkSpanIsFinishedThrows;
            started.add(span);
            return span;
        }).when(sdk).startTransaction(anyString(), anyString(), any());
        ops = new BridgeOps(runtime, new ChannelBridge(runtime.registry, () -> null), sdk, (task, delay) -> () -> { }, Runnable::run);
        spans = ops.spans();
    }

    private String begin() {
        final Outcome o = spans.startTransaction(owner, "name", "op", null);
        assertTrue(o.isOk());
        return (String) o.result.get("handle");
    }

    private static void assertReason(final Outcome.Reason reason, final Outcome o) {
        assertEquals(reason, o.reason);
    }

    // ---- startTransaction ---------------------------------------------------------------------------

    @Test
    public void startTransactionAnswersTheHandleAndTheSdkIds() {
        final Outcome o = spans.startTransaction(owner, "checkout", "ui.action", null);
        assertTrue(o.isOk());
        assertEquals("sp-1", o.result.get("handle"));
        assertEquals("s1", o.result.get("spanId"));
        assertEquals("trace-s1", o.result.get("traceId"));
        assertEquals(true, o.result.get("sampled"));
        assertEquals(4, o.result.size());
        assertEquals("checkout|ui.action", startArgs.get(0));
        assertNull("no attributes given: the two-argument SDK call", lastAttributes);
    }

    @Test
    public void startTransactionPassesTheAttributesWithTheirTypes() {
        final Outcome o = spans.startTransaction(owner, "n", "o", "{\"a\":\"x\",\"b\":2,\"c\":1.5,\"d\":true}");
        assertTrue(o.isOk());
        assertEquals("x", lastAttributes.get("a"));
        assertEquals(2L, lastAttributes.get("b"));
        assertEquals(1.5, lastAttributes.get("c"));
        assertEquals(true, lastAttributes.get("d"));
        assertEquals(java.util.Arrays.asList("a", "b", "c", "d"), new ArrayList<>(lastAttributes.keySet()));
        assertTrue(spans.startTransaction(owner, "n", "o", "{}").isOk());
        assertTrue("an empty object is attributes, not none", lastAttributes != null && lastAttributes.isEmpty());
    }

    @Test
    public void startTransactionValidatesEverythingBeforeTheSdkIsCalled() {
        final String tooLong = new String(new char[SpanBridge.TEXT_MAX_UNITS + 1]).replace('\0', 'x');
        final Object[][] bad = {
                {null, "o", null}, {"", "o", null}, {5, "o", null}, {tooLong, "o", null},
                {"n", null, null}, {"n", "", null}, {"n", 5, null}, {"n", tooLong, null},
                {"n", "o", 5}, {"n", "o", "not json"}, {"n", "o", "[1]"}, {"n", "o", "{\"a\":{}}"}, {"n", "o", "{\"a\":[1]}"},
                {"n", "o", "{\"a\":null}"}, {"n", "o", "{\"\":1}"}, {"n", "o", "{\"a\":\"" + tooLong + "\"}"}, {"n", "o", "{} x"},
        };
        for (final Object[] b : bad) {
            assertReason(Outcome.Reason.INVALID, spans.startTransaction(owner, b[0], b[1], b[2]));
        }
        verify(sdk, never()).startTransaction(anyString(), anyString(), any());
        assertEquals(0, runtime.spans.size());
        final String limit = new String(new char[SpanBridge.TEXT_MAX_UNITS]).replace('\0', 'x');
        assertTrue("exactly the limit is accepted", spans.startTransaction(owner, limit, limit, null).isOk());
    }

    @Test
    public void startTransactionAnswersUnavailableWhenTheSdkGivesNoSpanAndFailedWhenItThrows() {
        sdkGivesNoSpan = true;
        assertReason(Outcome.Reason.UNAVAILABLE, spans.startTransaction(owner, "n", "o", null));
        assertEquals("nothing is held for a span that does not exist", 0, runtime.spans.size());
        sdkGivesNoSpan = false;
        sdkThrows = true;
        assertReason(Outcome.Reason.FAILED, spans.startTransaction(owner, "n", "o", null));
        sdkThrows = false;
        assertEquals("the failed starts used no handle", "sp-1", begin());
    }

    @Test
    public void aJsNullArrivesAsJsonObjectNullAndMeansNotGiven() {
        // Capacitor hands a JS null to native as JSONObject.NULL, not as Java null: the facade always sends these three fields.
        final Outcome o = spans.startTransaction(owner, "n", "o", org.json.JSONObject.NULL);
        assertTrue(o.isOk());
        assertNull("no attributes: the two-argument SDK call", lastAttributes);
        final String h = (String) o.result.get("handle");
        assertTrue(spans.startChild(h, "c", org.json.JSONObject.NULL).isOk());
        assertEquals(java.util.Collections.singletonList("startChildSpan:c"), started.get(0).calls);
        assertTrue(spans.finish(h, org.json.JSONObject.NULL).isOk());
        assertEquals("startChildSpan:c", started.get(0).calls.get(0));
        assertEquals("finish", started.get(0).calls.get(1));
    }

    @Test
    public void aSpanThatIsFinishedAtBirthIsNoSpan() {
        sdkSpanBornFinished = true;
        assertReason(Outcome.Reason.UNAVAILABLE, spans.startTransaction(owner, "n", "o", null));
        assertEquals(0, runtime.spans.size());
        sdkSpanBornFinished = false;
        final String parent = begin();
        final FakeSpan parentSpan = started.get(started.size() - 1);
        parentSpan.childrenBornFinished = true;
        assertReason(Outcome.Reason.UNAVAILABLE, spans.startChild(parent, "c", null));
        assertEquals(1, runtime.spans.size());
        parentSpan.childrenBornFinished = false;
        assertEquals("the refused spans used no handle", "sp-2", (String) spans.startChild(parent, "c", null).result.get("handle"));
    }

    // ---- children --------------------------------------------------------------------------------------

    @Test
    public void aChildIsStartedUnderItsParentWithOrWithoutADescription() {
        final String parent = begin();
        final Outcome a = spans.startChild(parent, "db", null);
        assertTrue(a.isOk());
        assertEquals("sp-2", a.result.get("handle"));
        assertEquals("s1.0", a.result.get("spanId"));
        assertEquals("trace-s1", a.result.get("traceId"));
        assertFalse("only a transaction reports sampled", a.result.containsKey("sampled"));
        assertTrue(spans.startChild(parent, "db", "").isOk());
        assertTrue(spans.startChild(parent, "db", "select 1").isOk());
        assertEquals(java.util.Arrays.asList(
                "startChildSpan:db", "startChildSpan:db|", "startChildSpan:db|select 1"), started.get(0).calls);
    }

    @Test
    public void aChildValidatesBeforeLookingTheHandleUpAndStaleIsNotInvalid() {
        final String parent = begin();
        final String tooLong = new String(new char[SpanBridge.TEXT_MAX_UNITS + 1]).replace('\0', 'x');
        for (final Object[] bad : new Object[][] {{null, "o", null}, {"", "o", null}, {5, "o", null}, {parent, "", null}, {parent, null, null},
                {parent, 5, null}, {parent, "o", 5}, {parent, "o", tooLong}, {"sp-99", "", null}}) {
            assertReason(Outcome.Reason.INVALID, spans.startChild(bad[0], bad[1], bad[2]));
        }
        assertReason(Outcome.Reason.STALE, spans.startChild("sp-99", "o", null));
        assertTrue(started.get(0).calls.isEmpty());
    }

    @Test
    public void aChildTheSdkDoesNotGiveIsUnavailableAndAThrowIsFailed() {
        final String parent = begin();
        started.get(0).noChild = true;
        assertReason(Outcome.Reason.UNAVAILABLE, spans.startChild(parent, "o", null));
        assertEquals(1, runtime.spans.size());
        started.get(0).noChild = false;
        started.get(0).throwOnCall = true;
        assertReason(Outcome.Reason.FAILED, spans.startChild(parent, "o", null));
        assertEquals(1, runtime.spans.size());
    }

    // ---- update ----------------------------------------------------------------------------------------

    @Test
    public void anUpdateAppliesNameDescriptionAttributeAndStatusInThatOrder() {
        final String h = begin();
        final Outcome o = spans.update(h, "{\"status\":3,\"attributeName\":\"k\",\"attributeJson\":\"7\",\"description\":\"d\",\"name\":\"n2\"}");
        assertTrue(o.isOk());
        assertEquals(java.util.Arrays.asList("setName:n2", "setDescription:d", "setAttribute:k=7:Long", "setStatus:CANCELLED"), started.get(0).calls);
    }

    @Test
    public void anUpdateCanClearTheDescriptionAndSendsEachAttributeType() {
        final String h = begin();
        assertTrue(spans.update(h, "{\"description\":null}").isOk());
        assertTrue(spans.update(h, "{\"attributeName\":\"a\",\"attributeJson\":\"\\\"x\\\"\"}").isOk());
        assertTrue(spans.update(h, "{\"attributeName\":\"a\",\"attributeJson\":\"true\"}").isOk());
        assertTrue(spans.update(h, "{\"attributeName\":\"a\",\"attributeJson\":\"1.5\"}").isOk());
        assertEquals(java.util.Arrays.asList("setDescription:null", "setAttribute:a=x:String", "setAttribute:a=true:Boolean",
                "setAttribute:a=1.5:Double"), started.get(0).calls);
    }

    @Test
    public void everyStatusIntegerMapsToTheSdkEnumInTheDocumentedOrder() {
        final String h = begin();
        final SpanStatus[] order = {SpanStatus.OK, SpanStatus.ERROR, SpanStatus.TIMEOUT, SpanStatus.CANCELLED, SpanStatus.DEADLINE_EXCEEDED,
                SpanStatus.UNKNOWN};
        for (int i = 0; i < order.length; i++) {
            assertTrue(spans.update(h, "{\"status\":" + i + "}").isOk());
            assertEquals(order[i], started.get(0).status);
        }
        assertEquals("the SDK has exactly these six statuses", order.length, SpanStatus.values().length);
        for (int i = 0; i < order.length; i++) {
            assertEquals(order[i], SpanStatus.values()[i]);
        }
    }

    @Test
    public void anInvalidPatchAppliesNothing() {
        final String h = begin();
        final String tooLong = new String(new char[SpanBridge.TEXT_MAX_UNITS + 1]).replace('\0', 'x');
        final Object[] bad = {
                null, 5, "", "[]", "not json", "{} x", "{\"unknown\":1}", "{\"name\":\"\"}", "{\"name\":5}", "{\"name\":\"" + tooLong + "\"}",
                "{\"description\":5}", "{\"description\":\"" + tooLong + "\"}", "{\"attributeName\":\"a\"}", "{\"attributeJson\":\"1\"}",
                "{\"attributeName\":\"\",\"attributeJson\":\"1\"}", "{\"attributeName\":5,\"attributeJson\":\"1\"}",
                "{\"attributeName\":\"a\",\"attributeJson\":\"{}\"}", "{\"attributeName\":\"a\",\"attributeJson\":\"null\"}",
                "{\"attributeName\":\"a\",\"attributeJson\":1}", "{\"status\":6}", "{\"status\":-1}", "{\"status\":1.5}", "{\"status\":\"1\"}",
                "{\"status\":true}", "{\"status\":null}",
                "{\"name\":\"ok\",\"status\":9}", // one bad field: the good one is not applied
        };
        for (final Object b : bad) {
            assertReason(Outcome.Reason.INVALID, spans.update(h, b));
        }
        for (final Object badHandle : new Object[] {null, "", 5}) {
            assertReason(Outcome.Reason.INVALID, spans.update(badHandle, "{}"));
        }
        assertTrue(started.get(0).calls.isEmpty());
        assertTrue("an empty patch is valid and does nothing", spans.update(h, "{}").isOk());
    }

    @Test
    public void anUpdateOfAGoneSpanIsStaleAndAnSdkThrowIsFailed() {
        assertReason(Outcome.Reason.STALE, spans.update("sp-1", "{}"));
        final String h = begin();
        started.get(0).throwOnCall = true;
        assertReason(Outcome.Reason.FAILED, spans.update(h, "{\"name\":\"x\"}"));
        assertEquals("a failed update keeps the span", 1, runtime.spans.size());
    }

    // ---- finish ------------------------------------------------------------------------------------------

    @Test
    public void finishWithoutAStatusIsTheNoArgumentFinishAndReleasesTheHandle() {
        final String h = begin();
        assertTrue(spans.finish(h, null).isOk());
        assertEquals(java.util.Collections.singletonList("finish"), started.get(0).calls);
        assertEquals(0, runtime.spans.size());
        assertReason(Outcome.Reason.STALE, spans.finish(h, null));
        assertReason(Outcome.Reason.STALE, spans.update(h, "{}"));
        assertReason(Outcome.Reason.STALE, spans.startChild(h, "o", null));
    }

    @Test
    public void finishWithAStatusPassesItOn() {
        final String h = begin();
        assertTrue(spans.finish(h, 4L).isOk());
        assertEquals(java.util.Collections.singletonList("finish:DEADLINE_EXCEEDED"), started.get(0).calls);
        final String h2 = begin();
        assertTrue(spans.finish(h2, 0.0).isOk());
        assertEquals(java.util.Collections.singletonList("finish:OK"), started.get(1).calls);
    }

    @Test
    public void finishValidatesTheStatusAndTheHandle() {
        final String h = begin();
        for (final Object bad : new Object[] {6L, -1L, 1.5, "1", true}) {
            assertReason(Outcome.Reason.INVALID, spans.finish(h, bad));
        }
        for (final Object badHandle : new Object[] {null, "", 5}) {
            assertReason(Outcome.Reason.INVALID, spans.finish(badHandle, null));
        }
        assertTrue("invalid changes nothing", started.get(0).calls.isEmpty());
        assertEquals(1, runtime.spans.size());
    }

    @Test
    public void aSpanThatFailedToFinishIsSpentAnyway() {
        final String h = begin();
        started.get(0).throwOnCall = true;
        assertReason(Outcome.Reason.FAILED, spans.finish(h, null));
        assertEquals(0, runtime.spans.size());
        assertReason(Outcome.Reason.STALE, spans.finish(h, null));
    }

    @Test
    public void finishingAParentReleasesTheChildrenTheSdkCancelled() {
        final String parent = begin();
        final String child = (String) spans.startChild(parent, "c", null).result.get("handle");
        final String grandchild = (String) spans.startChild(child, "g", null).result.get("handle");
        final String other = begin(); // another transaction is not touched
        assertTrue(spans.finish(parent, null).isOk());
        assertEquals("only the unrelated transaction is left", 1, runtime.spans.size());
        assertReason(Outcome.Reason.STALE, spans.update(child, "{}"));
        assertReason(Outcome.Reason.STALE, spans.update(grandchild, "{}"));
        assertTrue(spans.update(other, "{}").isOk());
    }

    @Test
    public void aSpanTheSdkFinishedItselfIsStaleAndDropped() {
        final String h = begin();
        started.get(0).finished = true;
        assertReason(Outcome.Reason.STALE, spans.update(h, "{\"name\":\"x\"}"));
        assertEquals(0, runtime.spans.size());
        assertTrue(started.get(0).calls.isEmpty());
        final String h2 = begin();
        started.get(1).finished = true;
        assertReason(Outcome.Reason.STALE, spans.finish(h2, null));
        assertEquals(0, runtime.spans.size());
    }

    @Test
    public void aSpanThatCannotSayWhetherItIsFinishedIsStillCancelledAndNotHeld() {
        sdkSpanIsFinishedThrows = true;
        assertReason(Outcome.Reason.FAILED, spans.startTransaction(owner, "n", "o", null));
        assertEquals(0, runtime.spans.size());
        assertTrue("the span is cancelled although isFinished throws", started.get(0).calls.contains("finish:CANCELLED"));
    }

    @Test
    public void theEvictionLogLineIsWrittenOnPowersOfTwoOnly() {
        final boolean[] expected = {false, true, true, false, true, false, false, false, true};
        for (int n = 0; n < expected.length; n++) {
            assertEquals("count " + n, expected[n], SpanBridge.logsEviction(n));
        }
        assertFalse(SpanBridge.logsEviction(-1));
        assertTrue(SpanBridge.logsEviction(1L << 40));
        assertFalse(SpanBridge.logsEviction((1L << 40) + 1));
    }

    @Test
    public void aGetterThatThrowsAfterTheSdkMadeTheSpanCancelsItAndHoldsNothing() {
        sdkSpanGetterThrows = true;
        assertReason(Outcome.Reason.FAILED, spans.startTransaction(owner, "n", "o", null));
        assertEquals("no handle is held for a span JS never heard of", 0, runtime.spans.size());
        assertTrue("the span the SDK made is not left open", started.get(0).finished);
        assertEquals(SpanStatus.CANCELLED, started.get(0).status);
        sdkSpanGetterThrows = false;
        final String parent = begin();
        final FakeSpan p = started.get(1);
        p.childrenThrowOnGetter = true;
        assertReason(Outcome.Reason.FAILED, spans.startChild(parent, "c", null));
        assertTrue("the child the SDK made is cancelled", p.children.get(0).finished);
        assertEquals(SpanStatus.CANCELLED, p.children.get(0).status);
        assertEquals("only the parent is held", 1, runtime.spans.size());
        assertTrue(spans.update(parent, "{}").isOk());
    }

    // ---- the limit ---------------------------------------------------------------------------------------

    @Test
    public void theTableIsBoundedAndTheOldestSpanIsCancelledForTheNext() {
        for (int i = 0; i < SpanHandles.MAX_LIVE; i++) {
            begin();
        }
        assertEquals(SpanHandles.MAX_LIVE, runtime.spans.size());
        assertEquals("nothing evicted yet", 0, runtime.spans.evictions());
        assertFalse(started.get(0).finished);
        final String next = begin();
        assertEquals("the eviction is counted (and logged)", 1, runtime.spans.evictions());
        assertEquals("sp-" + (SpanHandles.MAX_LIVE + 1), next);
        assertEquals(SpanHandles.MAX_LIVE, runtime.spans.size());
        assertTrue("the oldest was cancelled", started.get(0).finished);
        assertEquals(SpanStatus.CANCELLED, started.get(0).status);
        assertFalse(started.get(1).finished);
        assertReason(Outcome.Reason.STALE, spans.update("sp-1", "{}"));
        assertTrue(spans.update("sp-2", "{}").isOk());
    }

    @Test
    public void aChildTooCountsAgainstTheLimit() {
        final String parent = begin();
        for (int i = 0; i < SpanHandles.MAX_LIVE - 1; i++) {
            assertTrue(spans.startChild(parent, "c", null).isOk());
        }
        assertEquals(SpanHandles.MAX_LIVE, runtime.spans.size());
        // The next child evicts its own parent, which cancels every child (the new one too): nothing is left and no dead handle is given.
        assertReason(Outcome.Reason.STALE, spans.startChild(parent, "c", null));
        assertEquals(0, runtime.spans.size());
        assertReason(Outcome.Reason.STALE, spans.update(parent, "{}"));
    }

    @Test
    public void evictingAParentAlsoDropsTheChildrenTheSdkCancelledWithIt() {
        final String t1 = begin();
        for (int i = 0; i < 64; i++) {
            assertTrue(spans.startChild(t1, "c", null).isOk());
        }
        final List<String> others = new ArrayList<>();
        for (int i = 0; i < 63; i++) {
            others.add(begin());
        }
        assertEquals(SpanHandles.MAX_LIVE, runtime.spans.size());
        final String t2 = begin(); // evicts t1: its 64 children were cancelled with it and do not keep their places
        assertEquals(64, runtime.spans.size());
        assertReason(Outcome.Reason.STALE, spans.update(t1, "{}"));
        for (final String h : others) {
            assertTrue(spans.update(h, "{}").isOk());
        }
        assertTrue(spans.update(t2, "{}").isOk());
        for (int i = 0; i < 64; i++) {
            begin(); // fills the table back to the limit without cancelling any of the 64 open ones
        }
        assertEquals(SpanHandles.MAX_LIVE, runtime.spans.size());
        assertFalse(started.get(1).finished); // the first of the others
    }

    @Test
    public void anEvictedSpanThatRefusesToFinishDoesNotBlockTheStart() {
        begin();
        started.get(0).throwOnCall = true;
        for (int i = 1; i < SpanHandles.MAX_LIVE; i++) {
            begin();
        }
        assertTrue(spans.startTransaction(owner, "n", "o", null).isOk());
        assertEquals(SpanHandles.MAX_LIVE, runtime.spans.size());
    }

    // ---- release -----------------------------------------------------------------------------------------

    @Test
    public void aReleaseCancelsTheOpenSpansAndLeavesTheFinishedOnes() {
        final String a = begin();
        final String b = begin();
        final String c = begin();
        assertTrue(spans.finish(b, null).isOk());
        started.get(2).throwOnCall = true; // one the SDK refuses must not strand the others
        spans.release();
        assertEquals(0, runtime.spans.size());
        assertEquals(SpanStatus.CANCELLED, started.get(0).status);
        assertEquals(java.util.Collections.singletonList("finish"), started.get(1).calls);
        assertReason(Outcome.Reason.STALE, spans.update(a, "{}"));
        assertReason(Outcome.Reason.STALE, spans.update(c, "{}"));
        spans.release(); // nothing left: nothing happens
    }

    @Test
    public void aReleaseOfOnePluginInstanceLeavesTheOthersSpans() {
        final Object other = new Object();
        final String mine = begin();
        final Outcome theirs = spans.startTransaction(other, "n", "o", null);
        final String child = (String) spans.startChild((String) theirs.result.get("handle"), "c", null).result.get("handle");
        spans.releaseOwned(owner);
        assertReason(Outcome.Reason.STALE, spans.update(mine, "{}"));
        assertTrue(spans.update((String) theirs.result.get("handle"), "{}").isOk());
        assertTrue("a child belongs to its parent's instance", spans.update(child, "{}").isOk());
        assertTrue(started.get(0).finished);
        assertFalse(started.get(1).finished);
        spans.releaseOwned(other);
        assertEquals(0, runtime.spans.size());
        spans.releaseOwned(other); // twice: nothing happens
    }

    @Test
    public void aStartAfterTheInstanceIsDestroyedIsRefusedWithoutAskingTheSdk() {
        final String parent = begin();
        spans.releaseOwned(owner);
        final int asked = startArgs.size();
        assertReason(Outcome.Reason.FAILED, spans.startTransaction(owner, "late", "op", null));
        assertEquals("the SDK is not asked", asked, startArgs.size());
        assertReason(Outcome.Reason.STALE, spans.startChild(parent, "c", null));
        assertEquals(0, runtime.spans.size());
        assertTrue(started.get(0).finished);
        assertEquals(1, started.size());
        assertEquals("a refused start is still validated first", Outcome.Reason.INVALID, reasonOf(spans.startTransaction(owner, "", "op", null)));
        final Object other = new Object();
        assertTrue("another instance is unaffected", spans.startTransaction(other, "n", "o", null).isOk());
    }

    @Test
    public void aTransactionTheSdkMadeWhileTheInstanceWasDestroyedIsCancelledAndRefused() {
        doAnswer(inv -> {
            final FakeSpan span = new FakeSpan("s" + nextId++, true);
            started.add(span);
            spans.releaseOwned(owner); // the destruction lands while the SDK is making the span
            return span;
        }).when(sdk).startTransaction(anyString(), anyString(), any());
        assertReason(Outcome.Reason.FAILED, spans.startTransaction(owner, "n", "o", null));
        assertEquals(SpanStatus.CANCELLED, started.get(0).status);
        assertTrue(started.get(0).finished);
        assertEquals(0, runtime.spans.size());
    }

    @Test
    public void aChildTheSdkMadeWhileTheInstanceWasDestroyedIsCancelledAndAnswersStale() {
        final String parent = begin();
        started.get(0).onChild = () -> spans.releaseOwned(owner);
        assertReason(Outcome.Reason.STALE, spans.startChild(parent, "c", null));
        assertEquals(1, started.get(0).children.size());
        assertTrue(started.get(0).children.get(0).finished);
        assertEquals(SpanStatus.CANCELLED, started.get(0).children.get(0).status);
        assertEquals(0, runtime.spans.size());
    }

    private static Outcome.Reason reasonOf(final Outcome o) {
        return o.reason;
    }

    @Test
    public void aStopCancelsTheOpenSpansAtOnceAndWhenItAnswers() {
        final String before = begin();
        final List<Runnable> stopDone = new ArrayList<>();
        doAnswer(inv -> {
            stopDone.add(inv.getArgument(0));
            return null;
        }).when(sdk).stop(any());
        final List<Outcome> answers = new ArrayList<>();
        ops.stop(answers::add);
        assertReason(Outcome.Reason.STALE, spans.update(before, "{}"));
        assertEquals(SpanStatus.CANCELLED, started.get(0).status);
        final String during = begin(); // JS sends calls until the stop answers
        stopDone.get(0).run();
        assertReason(Outcome.Reason.STALE, spans.update(during, "{}"));
        assertTrue(started.get(1).finished);
        assertEquals(1, answers.size());
    }

    @Test
    public void aLateStopAnswerDoesNotEndTheNextRunsSpans() {
        final List<Runnable> stopDone = new ArrayList<>();
        doAnswer(inv -> {
            stopDone.add(inv.getArgument(0));
            return null;
        }).when(sdk).stop(any());
        ops.stop(o -> { });
        ops.stop(o -> { }); // a second stop began: what it starts under belongs to a newer run
        final String next = begin();
        stopDone.get(0).run(); // the first stop answers late
        assertTrue("a span made after a later stop began is left alone", spans.update(next, "{}").isOk());
        stopDone.get(1).run();
        assertReason(Outcome.Reason.STALE, spans.update(next, "{}"));
    }

    @Test
    public void aStopThatThrowsStillReleases() {
        final String h = begin();
        doAnswer(inv -> {
            throw new IllegalStateException();
        }).when(sdk).stop(any());
        final List<Outcome> answers = new ArrayList<>();
        ops.stop(answers::add);
        assertReason(Outcome.Reason.STALE, spans.update(h, "{}"));
        assertReason(Outcome.Reason.FAILED, answers.get(0));
    }

    // ---- the plugin glue ----------------------------------------------------------------------------------

    private static final class RecordingCall implements BridgeGlue.Call {
        final Map<String, Object> data = new LinkedHashMap<>();
        final Map<String, Object> resolved = new LinkedHashMap<>();
        final List<String> rejects = new ArrayList<>();

        RecordingCall with(final String key, final Object value) {
            data.put(key, value);
            return this;
        }

        @Override public Object opt(final String key) { return data.get(key); }
        @Override public void resolve() { }
        @Override public void resolveWith(final Map<String, Object> result) { resolved.putAll(result); }
        @Override public void rejectCode(final String code) { rejects.add(code); }
    }

    @Test
    public void theGlueReadsTheContractFieldsAndRejectsCodesOnly() {
        final BridgeGlue glue = new BridgeGlue(runtime, ops, mock(BridgeGlue.Host.class));
        glue.onLoad();
        final RecordingCall nulls = new RecordingCall().with("name", "n").with("operation", "o").with("attributesJson", org.json.JSONObject.NULL);
        glue.startTransaction(nulls);
        assertEquals(java.util.Collections.emptyList(), nulls.rejects);
        final String nullHandle = (String) nulls.resolved.get("handle");
        glue.startChildSpan(new RecordingCall().with("handle", nullHandle).with("operation", "c").with("description", org.json.JSONObject.NULL));
        final RecordingCall nullFinish = new RecordingCall().with("handle", nullHandle).with("status", org.json.JSONObject.NULL);
        glue.finishSpan(nullFinish);
        assertEquals(java.util.Collections.emptyList(), nullFinish.rejects);
        assertEquals(java.util.Arrays.asList("startChildSpan:c", "finish"), started.get(0).calls);
        final RecordingCall start = new RecordingCall().with("name", "n").with("operation", "o").with("attributesJson", "{\"a\":1}");
        glue.startTransaction(start);
        final String h = (String) start.resolved.get("handle");
        assertEquals("sp-3", h);
        final RecordingCall child = new RecordingCall().with("handle", h).with("operation", "c").with("description", "d");
        glue.startChildSpan(child);
        assertEquals("sp-4", child.resolved.get("handle"));
        glue.updateSpan(new RecordingCall().with("handle", h).with("json", "{\"name\":\"x\"}"));
        glue.finishSpan(new RecordingCall().with("handle", h).with("status", 1L));
        assertEquals(java.util.Arrays.asList("startChildSpan:c|d", "setName:x", "finish:ERROR"), started.get(1).calls);
        final RecordingCall stale = new RecordingCall().with("handle", h).with("json", "{}");
        glue.updateSpan(stale);
        assertEquals(java.util.Collections.singletonList("bugsee.updateSpan.stale"), stale.rejects);
        final RecordingCall invalid = new RecordingCall().with("handle", h).with("status", 9L);
        glue.finishSpan(invalid);
        assertEquals(java.util.Collections.singletonList("bugsee.finishSpan.invalid"), invalid.rejects);
        final RecordingCall bad = new RecordingCall();
        glue.startTransaction(bad);
        assertEquals(java.util.Collections.singletonList("bugsee.startTransaction.invalid"), bad.rejects);
        sdkGivesNoSpan = true;
        final RecordingCall none = new RecordingCall().with("name", "n").with("operation", "o");
        glue.startTransaction(none);
        assertEquals(java.util.Collections.singletonList("bugsee.startTransaction.unavailable"), none.rejects);
    }

    @Test
    public void aPageReloadCancelsTheOpenSpans() {
        final BridgeGlue glue = new BridgeGlue(runtime, ops, mock(BridgeGlue.Host.class));
        glue.onLoad();
        glue.setCommitHook(false);
        final String h = begin();
        glue.onPageStarted();
        assertReason(Outcome.Reason.STALE, spans.update(h, "{}"));
        assertEquals(SpanStatus.CANCELLED, started.get(0).status);
    }

    @Test
    public void aDestroyedPluginCancelsItsOwnSpansAndNotAnotherInstancesSpans() {
        final BridgeGlue first = new BridgeGlue(runtime, ops, mock(BridgeGlue.Host.class));
        final BridgeGlue second = new BridgeGlue(runtime, ops, mock(BridgeGlue.Host.class));
        first.onLoad();
        second.onLoad();
        final RecordingCall a = new RecordingCall().with("name", "n").with("operation", "o");
        first.startTransaction(a);
        final RecordingCall b = new RecordingCall().with("name", "n").with("operation", "o");
        second.startTransaction(b);
        final String ha = (String) a.resolved.get("handle");
        final String hb = (String) b.resolved.get("handle");
        assertNotEquals(ha, hb);
        first.onDestroy();
        assertReason(Outcome.Reason.STALE, spans.update(ha, "{}"));
        assertEquals(SpanStatus.CANCELLED, started.get(0).status);
        assertTrue(spans.update(hb, "{}").isOk());
        first.onDestroy(); // a second destroy changes nothing
        assertTrue(spans.update(hb, "{}").isOk());
    }
}
