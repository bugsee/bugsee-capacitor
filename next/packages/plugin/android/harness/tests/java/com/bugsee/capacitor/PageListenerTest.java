package com.bugsee.capacitor;

import com.bugsee.capacitor.TestSupport.FakeEnv;
import com.bugsee.capacitor.TestSupport.FakeSdk;

import org.junit.Before;
import org.junit.Test;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;

/** The WebViewListener wiring (A10): page start and renderer loss must reach the glue. */
public class PageListenerTest {
    private WrapperRuntime runtime;
    private PageListener listener;

    @Before
    public void setUp() {
        runtime = TestSupport.runtime(new FakeEnv(), new FakeSdk());
        final BridgeGlue glue = new BridgeGlue(runtime, new BridgeOps(runtime, null, null), new BridgeGlue.Host() {
            @Override
            public void notifyListeners(final String event, final java.util.Map<String, Object> payload) {
            }

            @Override
            public boolean hasListeners(final String event) {
                return false;
            }

        });
        listener = new PageListener(glue);
        runtime.secure.publish(1, "main", 1, 1, new double[] {1, 1, 5, 5});
    }

    private int[] served() {
        return runtime.secure.serve(0);
    }

    @Test
    public void pageStartedFailsTheMainSurfaceClosed() {
        assertArrayEquals(new int[] {1, 1, 1, 1, 5, 5}, served());
        listener.onPageStarted(null);
        assertArrayEquals(new int[] {2, 1, 0, 0, 1000, 2000}, served());
        assertEquals(2, runtime.secure.page());
    }

    @Test
    public void rendererGoneFailsTheMainSurfaceClosedAndLeavesTheDefaultHandling() {
        assertFalse(listener.onRenderProcessGone(null, null));
        assertArrayEquals(new int[] {1, 1, 0, 0, 1000, 2000}, served());
        assertEquals("renderer loss is a new page generation too", 2, runtime.secure.page());
    }
}
