package com.bugsee.capacitor;

import com.bugsee.capacitor.TestSupport.FakeEnv;
import com.bugsee.capacitor.TestSupport.FakeSdk;
import com.bugsee.library.contracts.exchange.Breadcrumb;
import com.bugsee.library.contracts.exchange.BugseeExchangeFactory;
import com.bugsee.library.contracts.exchange.NetworkEvent;
import com.bugsee.library.contracts.internal.BugseeWrapperChannel;
import com.bugsee.library.contracts.internal.LogSource;
import com.bugsee.library.contracts.options.LogLevel;

import org.junit.Before;
import org.junit.Test;
import org.mockito.ArgumentCaptor;

import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

public class ChannelBridgeTest {
    private FakeSdk sdk;
    private WrapperRuntime runtime;
    private BugseeExchangeFactory factory;
    private ChannelBridge bridge;
    private BugseeWrapperChannel channel;

    @Before
    public void setUp() {
        sdk = new FakeSdk();
        runtime = TestSupport.runtime(new FakeEnv(), sdk);
        factory = mock(BugseeExchangeFactory.class);
        when(factory.currentTimestamp()).thenReturn(777L);
        bridge = new ChannelBridge(runtime.registry, () -> factory);
        runtime.registry.register(WrapperIdentity.initial());
        channel = sdk.lastChannel();
    }

    @Test
    public void logForwardsMappedValuesWithTheTimestampedOverload() {
        assertTrue(bridge.log("tag", "hello", 2, 5, 1234).isOk());
        verify(channel).log("tag", "hello", LogLevel.Warning, LogSource.WebView, 1234L);
    }

    @Test
    public void logResolvesMissingSourceAndTimestamp() {
        assertTrue(bridge.log(null, "hello", null, null, null).isOk());
        verify(channel).log(null, "hello", null, LogSource.Custom, BugseeWrapperChannel.TIMESTAMP_NOW);
        assertTrue(bridge.log("t", "m", 3, 4, -1).isOk());
        verify(channel).log("t", "m", LogLevel.Info, LogSource.Custom, BugseeWrapperChannel.TIMESTAMP_NOW);
    }

    @Test
    public void logWithoutAMessageIsInvalid() {
        assertEquals(Outcome.Reason.INVALID, bridge.log("t", null, 3, 98, -1).reason);
        assertEquals(Outcome.Reason.INVALID, bridge.log("t", 5, 3, 98, -1).reason);
        verify(channel, never()).log(any(), any(), any(), any(), anyLong());
    }

    @Test
    public void aThrowingChannelIsACodeOnlyFailure() {
        doThrow(new IllegalStateException("user text")).when(channel).log(any(), any(), any(), any(), anyLong());
        final Outcome o = bridge.log("t", "m", 3, 98, -1);
        assertEquals(Outcome.Reason.FAILED, o.reason);
        assertEquals("bugsee.channelLog.failed", Outcome.code("channelLog", o.reason));
    }

    @Test
    public void callsWithoutAChannelAreDroppedNotThrown() {
        final ChannelBridge orphan = new ChannelBridge(TestSupport.runtime(new FakeEnv(), new FakeSdk()).registry, () -> factory);
        assertTrue(orphan.log("t", "m", 3, 98, -1).isOk());
        assertEquals(Outcome.Reason.UNAVAILABLE, orphan.now().reason);
    }

    @Test
    public void nowReadsTheSdkClock() {
        when(channel.currentTimeMillis()).thenReturn(424242L);
        final Outcome o = bridge.now();
        assertTrue(o.isOk());
        assertEquals(424242L, o.ms);
    }

    // ---- network ----------------------------------------------------------------------------------

    @Test
    public void networkEventIsAlwaysSubmittedWithRequiresFilteringTrue() {
        final NetworkEvent event = mock(NetworkEvent.class);
        when(factory.createNetworkEvent(anyLong(), any(), any(), any(), any(), any(), any(), any(), anyLong(), anyInt(),
                any(), anyInt(), any(), any(), any(), any())).thenReturn(event);
        final String json = "{\"stage\":\"complete\",\"id\":\"r1\",\"method\":\"GET\",\"url\":\"https://x.test/\","
                + "\"headers\":{\"a\":\"b\"},\"size\":10,\"bodyByteSize\":4,\"responseCode\":200,"
                + "\"statusText\":\"OK\",\"timings\":{\"t\":1.5},\"webSocketEventType\":\"open\"}";
        assertTrue(bridge.networkEvent(json).isOk());
        verify(channel).addNetworkEvent(event, true);
        verify(channel, never()).addNetworkEvent(any(), eq(false));
        verify(event).setWebSocketEventType(NetworkEvent.WebSocketEventType.Open);

        @SuppressWarnings("unchecked")
        final ArgumentCaptor<Map<String, String>> headers = ArgumentCaptor.forClass(Map.class);
        @SuppressWarnings("unchecked")
        final ArgumentCaptor<Map<String, Double>> timings = ArgumentCaptor.forClass(Map.class);
        verify(factory).createNetworkEvent(eq(777L), eq(NetworkEvent.NetworkEventStage.RequestCompleted), eq("r1"), any(),
                eq("GET"), eq("https://x.test/"), headers.capture(), any(), eq(10L), eq(4), any(), eq(200), eq("OK"),
                any(), any(), timings.capture());
        assertEquals(1, headers.getValue().size());
        assertEquals("b", headers.getValue().get("a"));
        assertEquals(1, timings.getValue().size());
    }

    @Test
    public void networkEventSchemaRejectsUnknownFieldsAndAcceptsRedirectedUrl() {
        final NetworkEvent event = mock(NetworkEvent.class);
        when(factory.createNetworkEvent(anyLong(), any(), any(), any(), any(), any(), any(), any(), anyLong(), anyInt(),
                any(), anyInt(), any(), any(), any(), any())).thenReturn(event);
        assertTrue(bridge.networkEvent("{\"stage\":\"redirect\",\"redirectedUrl\":\"https://x.test/b\"}").isOk());
        assertEquals(Outcome.Reason.INVALID, bridge.networkEvent("{\"stage\":\"redirect\",\"requiresFiltering\":false}").reason);
        assertEquals(Outcome.Reason.INVALID, bridge.networkEvent("{\"stage\":\"redirect\",\"surprise\":1}").reason);
        verify(channel, org.mockito.Mockito.times(1)).addNetworkEvent(any(), anyBoolean());
        assertEquals(18, ChannelBridge.NETWORK_FIELDS.size());
    }

    @Test
    public void networkFieldsOfTheWrongTypeAreInvalidNotCoerced() {
        for (final String bad : new String[] {
                "{\"stage\":\"before\",\"id\":5}",
                "{\"stage\":\"before\",\"url\":true}",
                "{\"stage\":\"before\",\"method\":[\"GET\"]}",
                "{\"stage\":\"before\",\"size\":\"10\"}",
                "{\"stage\":\"before\",\"responseCode\":\"200\"}",
                "{\"stage\":\"before\",\"timestamp\":\"5\"}",
                "{\"stage\":\"before\",\"headers\":[\"a\"]}",
                "{\"stage\":\"before\",\"headers\":{\"a\":[\"x\",\"y\"]}}",
                "{\"stage\":\"before\",\"headers\":{\"a\":1}}",
                "{\"stage\":\"before\",\"timings\":{\"a\":\"x\"}}",
                "{\"stage\":\"before\",\"timings\":[1]}",
                "{\"stage\":\"before\",\"bodyAbsenceReason\":\"nope\"}",
                "{\"stage\":7}"}) {
            assertEquals(bad, Outcome.Reason.INVALID, bridge.networkEvent(bad).reason);
        }
        verify(channel, never()).addNetworkEvent(any(), anyBoolean());
    }

    @Test
    public void bodyByteSizeOutsideTheIntRangeIsInvalidNotNarrowed() {
        for (final String bad : new String[] {
                "{\"stage\":\"complete\",\"bodyByteSize\":2147483648}",
                "{\"stage\":\"complete\",\"bodyByteSize\":-2147483649}"}) {
            assertEquals(bad, Outcome.Reason.INVALID, bridge.networkEvent(bad).reason);
        }
        verify(channel, never()).addNetworkEvent(any(), anyBoolean());
    }

    @Test
    public void responseCodeOutsideTheContractRangeIsInvalidNotNarrowed() {
        for (final String bad : new String[] {
                "{\"stage\":\"complete\",\"responseCode\":4294967496}", // would narrow to 200
                "{\"stage\":\"complete\",\"responseCode\":2147483648}",
                "{\"stage\":\"complete\",\"responseCode\":-1}",
                "{\"stage\":\"complete\",\"responseCode\":1}",
                "{\"stage\":\"complete\",\"responseCode\":99}",
                "{\"stage\":\"complete\",\"responseCode\":600}",
                "{\"stage\":\"complete\",\"responseCode\":200.5}"}) {
            assertEquals(bad, Outcome.Reason.INVALID, bridge.networkEvent(bad).reason);
        }
        verify(channel, never()).addNetworkEvent(any(), anyBoolean());
    }

    @Test
    public void responseCodeInRangeIsForwardedAndAbsentIsZero() {
        final NetworkEvent event = mock(NetworkEvent.class);
        when(factory.createNetworkEvent(anyLong(), any(), any(), any(), any(), any(), any(), any(), anyLong(), anyInt(),
                any(), anyInt(), any(), any(), any(), any())).thenReturn(event);
        for (final int code : new int[] {0, 100, 200, 599}) {
            assertTrue(bridge.networkEvent("{\"stage\":\"complete\",\"responseCode\":" + code + "}").isOk());
        }
        assertTrue(bridge.networkEvent("{\"stage\":\"complete\"}").isOk());
        verify(factory, org.mockito.Mockito.times(2)).createNetworkEvent(anyLong(), any(), any(), any(), any(), any(), any(), any(),
                anyLong(), anyInt(), any(), eq(0), any(), any(), any(), any());
        verify(factory).createNetworkEvent(anyLong(), any(), any(), any(), any(), any(), any(), any(),
                anyLong(), anyInt(), any(), eq(200), any(), any(), any(), any());
        verify(factory).createNetworkEvent(anyLong(), any(), any(), any(), any(), any(), any(), any(),
                anyLong(), anyInt(), any(), eq(599), any(), any(), any(), any());
    }

    @Test
    public void theShippedBodyAbsenceReasonConstantIsTheFiveContractNames() {
        assertEquals(new java.util.TreeSet<>(java.util.Arrays.asList(
                "no_data", "size_too_large", "unsupported_content_type", "no_content_type", "cant_read_data")),
                new java.util.TreeSet<>(ChannelBridge.BODY_ABSENCE_REASONS));
        for (final String name : ChannelBridge.BODY_ABSENCE_REASONS) {
            assertTrue(name + " must map to an SDK enum constant", ChannelBridge.bodyAbsenceReason(name) != null);
        }
        assertNull(ChannelBridge.bodyAbsenceReason("encoded"));
        assertNull(ChannelBridge.bodyAbsenceReason(null));
    }

    @Test
    public void theFiveBodyAbsenceReasonsOfTheContractAreAccepted() {
        final NetworkEvent event = mock(NetworkEvent.class);
        when(factory.createNetworkEvent(anyLong(), any(), any(), any(), any(), any(), any(), any(), anyLong(), anyInt(),
                any(), anyInt(), any(), any(), any(), any())).thenReturn(event);
        for (final String reason : new String[] {"no_data", "size_too_large", "unsupported_content_type", "no_content_type", "cant_read_data"}) {
            assertTrue(reason, bridge.networkEvent("{\"stage\":\"complete\",\"bodyAbsenceReason\":\"" + reason + "\"}").isOk());
        }
        assertEquals(Outcome.Reason.INVALID, bridge.networkEvent("{\"stage\":\"complete\",\"bodyAbsenceReason\":\"encoded\"}").reason);
    }

    @Test
    public void networkEventValidation() {
        assertEquals(Outcome.Reason.INVALID, bridge.networkEvent("nope").reason);
        assertEquals(Outcome.Reason.INVALID, bridge.networkEvent("{}").reason);
        assertEquals(Outcome.Reason.INVALID, bridge.networkEvent("{\"stage\":\"sideways\"}").reason);
        assertEquals(Outcome.Reason.INVALID, bridge.networkEvent("{\"stage\":\"before\",\"webSocketEventType\":\"x\"}").reason);
        verify(channel, never()).addNetworkEvent(any(), anyBoolean());
        // The factory declined to build one.
        assertEquals(Outcome.Reason.UNAVAILABLE, bridge.networkEvent("{\"stage\":\"before\"}").reason);
    }

    // ---- breadcrumbs (A3) ----------------------------------------------------------------------------

    private static final String CRUMB = "{\"category\":\"c\",\"message\":\"m\",\"type\":\"t\",\"level\":\"info\"";

    @Test
    public void breadcrumbMapsLevelByNameAndAlwaysSubmitsWithRequiresFilteringTrue() {
        final Breadcrumb crumb = mock(Breadcrumb.class);
        when(factory.createBreadcrumb(anyLong(), any(), any(), any(), any(), any())).thenReturn(crumb);
        final String json = "{\"timestamp\":500,\"category\":\"c\",\"message\":\"m\",\"type\":\"default\","
                + "\"level\":\"warning\",\"data\":{\"a\":1,\"b\":null,\"c\":{\"d\":[1,null]}}}";
        assertTrue(bridge.breadcrumb(json).isOk());
        verify(channel).addBreadcrumb(crumb, true);
        verify(channel, never()).addBreadcrumb(any(), eq(false));

        @SuppressWarnings("unchecked")
        final ArgumentCaptor<Map<String, Object>> data = ArgumentCaptor.forClass(Map.class);
        verify(factory).createBreadcrumb(eq(500L), eq("c"), eq("m"), eq(Breadcrumb.Level.WARNING), eq("default"), data.capture());
        final Map<String, Object> first = data.getValue();
        assertEquals(1, first.get("a"));
        assertTrue("JSONObject.NULL is mapped to null", first.containsKey("b") && first.get("b") == null);
        assertTrue(first.get("c") instanceof Map);
    }

    @Test
    public void aRequiresFilteringFieldIsToleratedAndIgnored() {
        final Breadcrumb crumb = mock(Breadcrumb.class);
        when(factory.createBreadcrumb(anyLong(), any(), any(), any(), any(), any())).thenReturn(crumb);
        assertTrue(bridge.breadcrumb(CRUMB + ",\"requiresFiltering\":false}").isOk());
        verify(channel).addBreadcrumb(crumb, true);
    }

    @Test
    public void breadcrumbTimestampAbsentNonPositiveOrFutureIsStampedFromTheSdkClock() {
        final Breadcrumb crumb = mock(Breadcrumb.class);
        when(factory.createBreadcrumb(anyLong(), any(), any(), any(), any(), any())).thenReturn(crumb);
        assertTrue(bridge.breadcrumb(CRUMB + "}").isOk());
        assertTrue(bridge.breadcrumb(CRUMB + ",\"timestamp\":0}").isOk());
        assertTrue(bridge.breadcrumb(CRUMB + ",\"timestamp\":-5}").isOk());
        assertTrue(bridge.breadcrumb(CRUMB + ",\"timestamp\":778}").isOk());
        verify(factory, org.mockito.Mockito.times(4)).createBreadcrumb(eq(777L), any(), any(), any(), any(), any());
        assertTrue(bridge.breadcrumb(CRUMB + ",\"timestamp\":777}").isOk());
        assertTrue(bridge.breadcrumb(CRUMB + ",\"timestamp\":100}").isOk());
        verify(factory, org.mockito.Mockito.times(5)).createBreadcrumb(eq(777L), any(), any(), any(), any(), any());
        verify(factory).createBreadcrumb(eq(100L), any(), any(), any(), any(), any());
    }

    @Test
    public void aBreadcrumbTimestampThatIsNotANumberIsInvalid() {
        for (final String bad : new String[] {"\"100\"", "true", "[1]", "{}"}) {
            assertEquals(bad, Outcome.Reason.INVALID, bridge.breadcrumb(CRUMB + ",\"timestamp\":" + bad + "}").reason);
        }
        verify(channel, never()).addBreadcrumb(any(), anyBoolean());
        final Breadcrumb crumb = mock(Breadcrumb.class);
        when(factory.createBreadcrumb(anyLong(), any(), any(), any(), any(), any())).thenReturn(crumb);
        assertTrue("null means absent", bridge.breadcrumb(CRUMB + ",\"timestamp\":null}").isOk());
        verify(factory).createBreadcrumb(eq(777L), any(), any(), any(), any(), any());
    }

    @Test
    public void breadcrumbValidation() {
        assertEquals(Outcome.Reason.INVALID, bridge.breadcrumb("nope").reason);
        assertEquals(Outcome.Reason.INVALID, bridge.breadcrumb(null).reason);
        assertEquals(Outcome.Reason.INVALID, bridge.breadcrumb("{\"message\":\"m\",\"type\":\"t\",\"level\":\"info\"}").reason);
        assertEquals("level is required", Outcome.Reason.INVALID,
                bridge.breadcrumb("{\"category\":\"c\",\"message\":\"m\",\"type\":\"t\"}").reason);
        assertEquals(Outcome.Reason.INVALID, bridge.breadcrumb("{\"category\":\"c\",\"message\":\"m\",\"type\":\"t\",\"level\":\"loud\"}").reason);
        assertEquals(Outcome.Reason.INVALID, bridge.breadcrumb(CRUMB + ",\"data\":[1]}").reason);
        assertEquals("unknown fields are invalid", Outcome.Reason.INVALID, bridge.breadcrumb(CRUMB + ",\"extra\":1}").reason);
        verify(channel, never()).addBreadcrumb(any(), anyBoolean());
    }
}
