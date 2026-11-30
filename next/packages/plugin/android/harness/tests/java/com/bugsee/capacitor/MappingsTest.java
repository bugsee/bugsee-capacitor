package com.bugsee.capacitor;

import com.bugsee.library.contracts.exchange.Breadcrumb;
import com.bugsee.library.contracts.internal.BugseeWrapperChannel;
import com.bugsee.library.contracts.internal.DataRequestTypes;
import com.bugsee.library.contracts.internal.LogSource;
import com.bugsee.library.contracts.options.LogLevel;
import com.bugsee.library.contracts.options.NdkOptions;

import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

/**
 * Every constant this plugin maps is pinned here by SDK SYMBOL. If the pinned SDK changes a value
 * or a name, one of these fails and the mapping must be re-derived.
 */
public class MappingsTest {
    @Test
    public void breadcrumbLevelsAreMatchedByTheSdksOwnNames() {
        assertSame(Breadcrumb.Level.DEBUG, ChannelBridge.levelByName("debug"));
        assertSame(Breadcrumb.Level.INFO, ChannelBridge.levelByName("info"));
        assertSame(Breadcrumb.Level.WARNING, ChannelBridge.levelByName("warning"));
        assertSame(Breadcrumb.Level.ERROR, ChannelBridge.levelByName("error"));
        assertSame(Breadcrumb.Level.FATAL, ChannelBridge.levelByName("fatal"));
        assertNull(ChannelBridge.levelByName("Debug"));
        assertNull(ChannelBridge.levelByName("verbose"));
        assertEquals(5, Breadcrumb.Level.values().length);
    }

    @Test
    public void logLevelsFollowTheSdksRawValues() {
        assertSame(LogLevel.Error, ChannelBridge.mapLevel(1));
        assertSame(LogLevel.Warning, ChannelBridge.mapLevel(2));
        assertSame(LogLevel.Info, ChannelBridge.mapLevel(3));
        assertSame(LogLevel.Debug, ChannelBridge.mapLevel(4));
        assertSame(LogLevel.Verbose, ChannelBridge.mapLevel(5));
        assertNull(ChannelBridge.mapLevel(0));
        assertNull(ChannelBridge.mapLevel(6));
        assertNull(ChannelBridge.mapLevel(null));
        assertNull(ChannelBridge.mapLevel("3"));
        assertNull(ChannelBridge.mapLevel(300));
    }

    @Test
    public void logSourcesFollowTheSdksRawValuesAndOnlyTheFiveAcceptedPass() {
        assertSame(LogSource.Unknown, ChannelBridge.mapSource(0));
        assertSame(LogSource.StdOut, ChannelBridge.mapSource(1));
        assertSame(LogSource.StdErr, ChannelBridge.mapSource(2));
        assertSame(LogSource.WebView, ChannelBridge.mapSource(5));
        assertSame(LogSource.Custom, ChannelBridge.mapSource(98));
        // LogCat, Bugsee, Internal are not submittable by a wrapper, and missing/invalid is Custom.
        assertSame(LogSource.Custom, ChannelBridge.mapSource(3));
        assertSame(LogSource.Custom, ChannelBridge.mapSource(4));
        assertSame(LogSource.Custom, ChannelBridge.mapSource(99));
        assertSame(LogSource.Custom, ChannelBridge.mapSource(null));
        assertSame(LogSource.Custom, ChannelBridge.mapSource("x"));
        assertSame(LogSource.Custom, ChannelBridge.mapSource(1.5));
        assertEquals(98, LogSource.Custom.getValue());
    }

    @Test
    public void timestampRules() {
        assertEquals(BugseeWrapperChannel.TIMESTAMP_NOW, ChannelBridge.mapTimestamp(-1));
        assertEquals(-1L, BugseeWrapperChannel.TIMESTAMP_NOW);
        assertEquals(BugseeWrapperChannel.TIMESTAMP_NOW, ChannelBridge.mapTimestamp(null));
        assertEquals(BugseeWrapperChannel.TIMESTAMP_NOW, ChannelBridge.mapTimestamp(Double.NaN));
        assertEquals(BugseeWrapperChannel.TIMESTAMP_NOW, ChannelBridge.mapTimestamp(-5000));
        assertEquals(0L, ChannelBridge.mapTimestamp(0));
        assertEquals(1234567L, ChannelBridge.mapTimestamp(1234567));
    }

    private static boolean hasTimestampedLog() {
        try {
            final java.lang.reflect.Field f = ChannelBridge.class.getDeclaredField("HAS_TIMESTAMPED_LOG");
            f.setAccessible(true);
            return f.getBoolean(null);
        } catch (final ReflectiveOperationException e) {
            throw new AssertionError("HAS_TIMESTAMPED_LOG missing");
        }
    }

    @Test
    public void otherSymbolsWeDependOn() {
        assertEquals("vh", DataRequestTypes.VIEW_HIERARCHY);
        assertEquals(500L, DataRequestTypes.VIEW_HIERARCHY_TIMEOUT_MS);
        assertEquals("com.bugsee.option.capture.crash-signals", NdkOptions.CrashSignals);
        assertEquals(NdkOptions.CrashSignals, LaunchOptions.REQUIRED_KEY);
        assertEquals("com.bugsee.lifecycle.", LifecycleNames.PREFIX);
        assertTrue("the pinned SDK has the five-argument log", hasTimestampedLog());
    }
}
