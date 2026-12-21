package com.bugsee.capacitor;

import com.bugsee.capacitor.TestSupport.FakeEnv;
import com.bugsee.capacitor.TestSupport.FakeSdk;
import com.getcapacitor.WebViewListener;

import org.junit.Before;
import org.junit.Test;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;

/**
 * Capacitor runs Plugin.load() inside the Bridge constructor and Bridge.Builder.create() then REPLACES
 * the listener list: a listener added in load() is dropped. The fake bridge reproduces that order.
 */
public class PageListenerRegistrationTest {
    /** Mimics the bridge: a replaceable list, and the dispatch BridgeWebViewClient does over it. */
    private static final class FakeBridge implements PageListenerRegistration.Target {
        List<WebViewListener> listeners = new ArrayList<>();

        @Override
        public void add(final WebViewListener l) {
            listeners.add(l);
        }

        @Override
        public void remove(final WebViewListener l) {
            listeners.remove(l);
        }

        void builderReplacesTheList() {
            listeners = new ArrayList<>();
        }

        void pageStarted() {
            for (final WebViewListener l : listeners) {
                l.onPageStarted(null);
            }
        }

        void rendererGone() {
            for (final WebViewListener l : listeners) {
                l.onRenderProcessGone(null, null);
            }
        }
    }

    private static final class FakeUi implements UiThread {
        final ArrayDeque<Runnable> queue = new ArrayDeque<>();

        @Override
        public boolean isCurrent() {
            return false;
        }

        @Override
        public void post(final Runnable task) {
            queue.add(task);
        }

        @Override
        public long nowMs() {
            return 0;
        }

        void drain() {
            while (!queue.isEmpty()) {
                queue.poll().run();
            }
        }
    }

    private WrapperRuntime runtime;
    private BridgeGlue glue;
    private FakeBridge bridge;
    private FakeUi ui;
    private PageListenerRegistration registration;

    @Before
    public void setUp() {
        runtime = TestSupport.runtime(new FakeEnv(), new FakeSdk());
        glue = new BridgeGlue(runtime, new BridgeOps(runtime, null, null), new BridgeGlue.Host() {
            @Override
            public void notifyListeners(final String event, final Map<String, Object> payload) {
            }

            @Override
            public boolean hasListeners(final String event) {
                return false;
            }
        });
        bridge = new FakeBridge();
        ui = new FakeUi();
        registration = new PageListenerRegistration(bridge, new PageListener(glue), glue, ui);
        runtime.secure.publish(1, "main", 1, 1, new double[] {1, 1, 5, 5});
    }

    /** load() runs, then the Builder replaces the list, then the UI-thread queue runs. */
    private void constructBridge() {
        registration.onLoad();
        bridge.builderReplacesTheList();
    }

    @Test
    public void rendererGoneStillReachesTheGlueAfterTheBuilderReplacedTheList() {
        glue.setCommitHook(true);
        constructBridge();
        ui.drain();
        bridge.rendererGone();
        assertEquals("renderer loss is a new page generation", 2, runtime.secure.page());
    }

    @Test
    public void inFallbackModeAPageStartAfterTheReplacementStillReachesTheGlue() {
        glue.setCommitHook(false);
        constructBridge();
        ui.drain();
        final int before = runtime.secure.page();
        bridge.pageStarted();
        assertEquals(before + 1, runtime.secure.page());
    }

    @Test
    public void inFallbackModeTheNavigationStartedDuringConstructionIsCaptured() {
        glue.setCommitHook(false);
        constructBridge(); // its page start went to the discarded list
        assertEquals(1, runtime.secure.page());
        ui.drain();
        assertEquals("the lost page start is treated as one", 2, runtime.secure.page());
    }

    @Test
    public void withTheCommitHookTheReRegistrationBumpsNothing() {
        glue.setCommitHook(true);
        constructBridge();
        ui.drain();
        assertEquals(1, runtime.secure.page());
    }

    @Test
    public void reRegistrationIsIdempotent() {
        glue.setCommitHook(false);
        constructBridge();
        ui.drain();
        registration.ensureRegistered();
        ui.drain();
        registration.ensureRegistered();
        ui.drain();
        assertEquals(1, bridge.listeners.size());
        assertEquals("only the first re-registration counts as a captured start", 2, runtime.secure.page());
        bridge.pageStarted();
        assertEquals("and one registration means one bump per start", 3, runtime.secure.page());
    }

    @Test
    public void pluginCallsBeforeThePostRunNeverScheduleASecondReRegistration() {
        glue.setCommitHook(true);
        constructBridge();
        registration.ensureRegistered();
        registration.ensureRegistered();
        assertEquals("one pending re-registration, not one per call", 1, ui.queue.size());
        ui.drain();
        bridge.rendererGone();
        assertEquals(2, runtime.secure.page());
        registration.ensureRegistered();
        assertFalse("settled: no more work", !ui.queue.isEmpty());
    }
}
