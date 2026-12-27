package com.bugsee.capacitor;

import com.bugsee.capacitor.TestSupport.FakeEnv;
import com.bugsee.capacitor.TestSupport.FakeSdk;
import com.bugsee.library.contracts.internal.BugseeWrapper;

import android.content.Context;
import android.content.res.AssetManager;

import org.junit.Test;

import java.io.ByteArrayInputStream;
import java.io.FileNotFoundException;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** The Capacitor runtime version in the wrapper context (A12): what is read from the app's assets and how it reaches the SDK. */
public class CapacitorNativeVersionTest {
    private static Context appWith(final byte[] asset) throws Exception {
        final Context context = mock(Context.class);
        final AssetManager assets = mock(AssetManager.class);
        if (asset == null) {
            when(assets.open(CapacitorNativeVersion.ASSET_NAME)).thenThrow(new FileNotFoundException());
        } else {
            when(assets.open(CapacitorNativeVersion.ASSET_NAME)).thenReturn(new ByteArrayInputStream(asset));
        }
        when(context.getAssets()).thenReturn(assets);
        return context;
    }

    private static Context appWith(final String text) throws Exception {
        return appWith(text.getBytes(StandardCharsets.UTF_8));
    }

    private static Map<String, String> only(final String value) {
        final Map<String, String> m = new HashMap<>();
        m.put("capacitor-native", value);
        return m;
    }

    @Test
    public void theKeyAndTheAssetNameAreTheOnesTheScriptAndTheFacadeUse() {
        assertEquals("capacitor-native", WrapperIdentity.CONTEXT_CAPACITOR_NATIVE);
        assertEquals("bugsee_capacitor_native_version.txt", CapacitorNativeVersion.ASSET_NAME);
    }

    @Test
    public void readsTheRecordedVersion() throws Exception {
        assertEquals("6.2.4", CapacitorNativeVersion.recorded(appWith("6.2.4")));
        assertEquals("8.7.1", CapacitorNativeVersion.recorded(appWith("  8.7.1\r\n")));
        assertEquals("8.0.0-rc.1+b5", CapacitorNativeVersion.recorded(appWith("8.0.0-rc.1+b5\n")));
        assertEquals(only("7.4.0"), CapacitorNativeVersion.facts(appWith("7.4.0\n")));
    }

    @Test
    public void nothingRecordedOrNotAVersionIsUnknown() throws Exception {
        assertEquals("", CapacitorNativeVersion.recorded(null));
        assertEquals("", CapacitorNativeVersion.recorded(appWith((byte[]) null)));
        assertEquals(only("unknown"), CapacitorNativeVersion.facts(appWith((byte[]) null)));
        assertEquals(only("unknown"), CapacitorNativeVersion.facts(null));
        final Context noAssets = mock(Context.class);
        assertEquals(only("unknown"), CapacitorNativeVersion.facts(noAssets));
        for (final String bad : new String[] {"", "  \n", "8", "8.7", "v8.7.1", "8.7.1 beta", "8.7.x", "8.7.1-", "8.7.1+", "8.7.1\n9.0.0", "\u0668.7.1", "8.7.1-" + "a".repeat(80)}) {
            assertEquals(bad, "", CapacitorNativeVersion.parse(bad));
            assertEquals(bad, only("unknown"), CapacitorNativeVersion.facts(appWith(bad)));
        }
        assertEquals("", CapacitorNativeVersion.parse(null));
        // far more than the cap: only the start is read, so a version that begins after it is never seen
        assertEquals("", CapacitorNativeVersion.recorded(appWith(" ".repeat(5000) + "8.7.1")));
        assertEquals("8.7.1", CapacitorNativeVersion.recorded(appWith("8.7.1" + " ".repeat(5000))));
    }

    @Test
    public void nativeFactsAreInTheEarlyRegistrationAndWinOverWhatJsSends() {
        final FakeSdk sdk = new FakeSdk();
        final WrapperRuntime runtime = TestSupport.runtime(new FakeEnv(), sdk);
        runtime.registry.setNativeFacts(only("8.7.1"));
        assertTrue(runtime.registry.register(WrapperIdentity.initial()));
        assertEquals(only("8.7.1"), sdk.wrappers.get(0).getContext());

        final BridgeOps ops = new BridgeOps(runtime, null, null);
        assertTrue(ops.setWrapperInfo("{\"context\":{\"capacitor-core\":\"8.7.0\",\"capacitor-native\":\"1.0.0\",\"a\":\"b\"}}").isOk());
        final BugseeWrapper w = sdk.wrappers.get(1);
        final Map<String, String> expected = new HashMap<>();
        expected.put("capacitor-core", "8.7.0");
        expected.put("capacitor-native", "8.7.1");
        expected.put("a", "b");
        assertEquals(expected, w.getContext());
    }

    @Test
    public void theEarlyProviderRegistersWithTheRecordedVersionInTheContext() throws Exception {
        final FakeSdk sdk = new FakeSdk();
        final WrapperRuntime runtime = TestSupport.runtime(new FakeEnv(), sdk);
        WrapperEarlyRegistrationProvider.registerEarly(runtime, appWith("7.6.11"));
        assertEquals(only("7.6.11"), sdk.wrappers.get(0).getContext());

        final FakeSdk bare = new FakeSdk();
        WrapperEarlyRegistrationProvider.registerEarly(TestSupport.runtime(new FakeEnv(), bare), null);
        assertEquals(only("unknown"), bare.wrappers.get(0).getContext());
    }

    @Test
    public void factsSetLaterByThePluginLoadNeverReplaceTheProvidersAndAreInTheNextRegistration() {
        final FakeSdk sdk = new FakeSdk();
        final WrapperRuntime runtime = TestSupport.runtime(new FakeEnv(), sdk);
        // The provider never ran (a host removed it): the plugin's load supplies the facts, and the next registration has them.
        runtime.registry.setNativeFactsIfAbsent(only("6.2.4"));
        final BridgeOps ops = new BridgeOps(runtime, null, null);
        assertTrue(ops.setWrapperInfo("{\"context\":{\"capacitor-core\":\"6.2.4\"}}").isOk());
        final Map<String, String> expected = new HashMap<>();
        expected.put("capacitor-core", "6.2.4");
        expected.put("capacitor-native", "6.2.4");
        assertEquals(expected, sdk.wrappers.get(0).getContext());
        // Facts that are already there win over a later offer.
        runtime.registry.setNativeFactsIfAbsent(only("9.9.9"));
        assertTrue(ops.setWrapperInfo("{\"build\":\"2\"}").isOk());
        assertEquals(only("6.2.4"), sdk.wrappers.get(1).getContext());
    }

    @Test
    public void withoutNativeFactsTheContextIsExactlyWhatJsSent() {
        final FakeSdk sdk = new FakeSdk();
        final WrapperRuntime runtime = TestSupport.runtime(new FakeEnv(), sdk);
        final WrapperIdentity identity = new WrapperIdentity("capacitor", "1", "1", only("x"));
        assertSame(identity, identity.withFacts(null));
        assertSame(identity, identity.withFacts(new HashMap<>()));
        runtime.registry.setNativeFacts(null);
        assertTrue(runtime.registry.register(identity));
        assertEquals(only("x"), sdk.wrappers.get(0).getContext());
    }
}
