package com.bugsee.capacitor;

import android.util.DisplayMetrics;
import android.view.Display;
import android.view.View;
import android.view.ViewTreeObserver;

import org.junit.Before;
import org.junit.Test;
import org.mockito.ArgumentCaptor;

import java.util.ArrayList;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The UI-thread sampling logic with mocked views: attach/detach reset, listener registration and
 * removal, resample throttle. What a JVM cannot show (real layout callbacks and window moves) is
 * listed in the work package report.
 */
public class AndroidDisplayEnvironmentTest {
    private static final class FakeUi implements UiThread {
        long now = 10_000;
        final List<Runnable> posted = new ArrayList<>();
        boolean onUi = true;

        @Override
        public boolean isCurrent() {
            return onUi;
        }

        @Override
        public void post(final Runnable task) {
            posted.add(task);
        }

        @Override
        public long nowMs() {
            return now;
        }

        void drain() {
            final List<Runnable> copy = new ArrayList<>(posted);
            posted.clear();
            for (final Runnable r : copy) {
                r.run();
            }
        }
    }

    private FakeUi ui;
    private AndroidDisplayEnvironment env;
    private View view;
    private ViewTreeObserver observer;
    private Display display;
    private final int[] origin = {7, 9};
    private boolean attached;
    private android.content.Context context;
    private android.hardware.display.DisplayManager displayManager;

    @Before
    public void setUp() {
        ui = new FakeUi();
        env = new AndroidDisplayEnvironment(ui);
        view = mock(View.class);
        observer = mock(ViewTreeObserver.class);
        display = mock(Display.class);
        attached = true;
        context = mock(android.content.Context.class);
        displayManager = mock(android.hardware.display.DisplayManager.class);
        when(context.getSystemService(android.content.Context.DISPLAY_SERVICE)).thenReturn(displayManager);
        when(view.getContext()).thenReturn(context);
        when(observer.isAlive()).thenReturn(true);
        when(view.getViewTreeObserver()).thenReturn(observer);
        when(view.isAttachedToWindow()).thenAnswer(i -> attached);
        when(view.getDisplay()).thenReturn(display);
        when(display.getDisplayId()).thenReturn(3);
        doAnswer(i -> {
            final int[] out = i.getArgument(0);
            out[0] = origin[0];
            out[1] = origin[1];
            return null;
        }).when(view).getLocationOnScreen(any(int[].class));
        doAnswer(i -> {
            final DisplayMetrics m = i.getArgument(0);
            m.widthPixels = 1080;
            m.heightPixels = 2400;
            m.density = 2.75f;
            return null;
        }).when(display).getRealMetrics(any(DisplayMetrics.class));
    }

    @Test
    public void bindingAnAttachedViewSamplesOriginDisplayBoundsAndDensity() {
        env.bindSurface("main", view);
        final DisplayEnvironment.SurfaceSample s = env.surfaceSample("main");
        assertNotNull(s);
        assertEquals(7, s.x);
        assertEquals(9, s.y);
        assertEquals(3, s.display);
        assertEquals(1080, s.width);
        assertEquals(2400, s.height);
        assertEquals(2.75, s.density, 1e-6);
        assertNull("an unbound surface is unknown", env.surfaceSample("other"));
    }

    @Test
    public void detachResetsTheSampleToUnknownAndStopsObserving() {
        env.bindSurface("main", view);
        final ArgumentCaptor<View.OnAttachStateChangeListener> attach = ArgumentCaptor.forClass(View.OnAttachStateChangeListener.class);
        verify(view).addOnAttachStateChangeListener(attach.capture());
        assertNotNull(env.surfaceSample("main"));
        attached = false;
        attach.getValue().onViewDetachedFromWindow(view);
        assertNull("a detached view must be unknown", env.surfaceSample("main"));
        verify(observer).removeOnPreDrawListener(any());
        verify(observer).removeOnGlobalLayoutListener(any());
        // and it recovers on re-attach
        attached = true;
        attach.getValue().onViewAttachedToWindow(view);
        assertNotNull(env.surfaceSample("main"));
    }

    @Test
    public void aViewThatIsNotAttachedYieldsNoSampleUntilItAttaches() {
        attached = false;
        env.bindSurface("main", view);
        assertNull(env.surfaceSample("main"));
        final ArgumentCaptor<View.OnAttachStateChangeListener> attach = ArgumentCaptor.forClass(View.OnAttachStateChangeListener.class);
        verify(view).addOnAttachStateChangeListener(attach.capture());
        attached = true;
        attach.getValue().onViewAttachedToWindow(view);
        assertNotNull(env.surfaceSample("main"));
    }

    @Test
    public void preDrawAndLayoutCallbacksRefreshTheSample() {
        env.bindSurface("main", view);
        final ArgumentCaptor<ViewTreeObserver.OnPreDrawListener> pre = ArgumentCaptor.forClass(ViewTreeObserver.OnPreDrawListener.class);
        final ArgumentCaptor<ViewTreeObserver.OnGlobalLayoutListener> layout = ArgumentCaptor.forClass(ViewTreeObserver.OnGlobalLayoutListener.class);
        verify(observer).addOnPreDrawListener(pre.capture());
        verify(observer).addOnGlobalLayoutListener(layout.capture());
        origin[0] = 100;
        assertTrue(pre.getValue().onPreDraw());
        assertEquals(100, env.surfaceSample("main").x);
        origin[1] = 200;
        layout.getValue().onGlobalLayout();
        assertEquals(200, env.surfaceSample("main").y);
    }

    @Test
    public void preDrawOnlyRereadsThePositionNotTheDisplayMetrics() {
        env.bindSurface("main", view);
        final ArgumentCaptor<ViewTreeObserver.OnPreDrawListener> pre = ArgumentCaptor.forClass(ViewTreeObserver.OnPreDrawListener.class);
        verify(observer).addOnPreDrawListener(pre.capture());
        final int afterBind = metricsReads();
        for (int i = 0; i < 20; i++) {
            origin[0] = i;
            pre.getValue().onPreDraw();
        }
        assertEquals("pre-draw must not query display metrics", afterBind, metricsReads());
        assertEquals(19, env.surfaceSample("main").x);
    }

    @SuppressWarnings("deprecation")
    private int metricsReads() {
        return org.mockito.Mockito.mockingDetails(display).getInvocations().stream()
                .mapToInt(i -> i.getMethod().getName().equals("getRealMetrics") ? 1 : 0).sum();
    }

    @Test
    public void aLayoutPassRereadsThePositionButDoesNotQueryTheDisplayServiceOnceASampleExists() {
        env.bindSurface("main", view);
        final ArgumentCaptor<ViewTreeObserver.OnGlobalLayoutListener> layout = ArgumentCaptor.forClass(ViewTreeObserver.OnGlobalLayoutListener.class);
        verify(observer).addOnGlobalLayoutListener(layout.capture());
        final int afterBind = metricsReads();
        for (int i = 0; i < 20; i++) {
            origin[1] = 100 + i;
            layout.getValue().onGlobalLayout();
        }
        assertEquals("layout passes must not query display metrics", afterBind, metricsReads());
        assertEquals("but the position is still sampled", 119, env.surfaceSample("main").y);
    }

    @Test
    public void theFirstLayoutStillProducesACompleteSampleWhenAttachGaveNone() {
        attached = false;
        env.bindSurface("main", view); // not attached yet: no sample, no display info
        assertNull(env.surfaceSample("main"));
        final ArgumentCaptor<View.OnAttachStateChangeListener> attach = ArgumentCaptor.forClass(View.OnAttachStateChangeListener.class);
        verify(view).addOnAttachStateChangeListener(attach.capture());
        // attached, but the display lookup failed at attach time, so there is no display info yet
        attached = true;
        when(view.getDisplay()).thenReturn(null);
        attach.getValue().onViewAttachedToWindow(view);
        assertNull(env.surfaceSample("main"));
        when(view.getDisplay()).thenReturn(display);
        final ArgumentCaptor<ViewTreeObserver.OnGlobalLayoutListener> layout = ArgumentCaptor.forClass(ViewTreeObserver.OnGlobalLayoutListener.class);
        verify(observer).addOnGlobalLayoutListener(layout.capture());
        layout.getValue().onGlobalLayout();
        final DisplayEnvironment.SurfaceSample s = env.surfaceSample("main");
        assertNotNull("the first layout with a display must yield a complete sample", s);
        assertEquals(1080, s.width);
        assertEquals(2.75, s.density, 1e-6);
    }

    @Test
    public void layoutConfigurationAndDisplayEventsRefreshTheDisplayMetrics() {
        env.bindSurface("main", view);
        final ArgumentCaptor<ViewTreeObserver.OnGlobalLayoutListener> layout = ArgumentCaptor.forClass(ViewTreeObserver.OnGlobalLayoutListener.class);
        verify(observer).addOnGlobalLayoutListener(layout.capture());
        final ArgumentCaptor<android.hardware.display.DisplayManager.DisplayListener> dl =
                ArgumentCaptor.forClass(android.hardware.display.DisplayManager.DisplayListener.class);
        verify(displayManager).registerDisplayListener(dl.capture(), any());
        final ArgumentCaptor<android.content.ComponentCallbacks> cb = ArgumentCaptor.forClass(android.content.ComponentCallbacks.class);
        verify(context).registerComponentCallbacks(cb.capture());

        int reads = metricsReads();
        dl.getValue().onDisplayChanged(3);
        assertEquals(reads + 1, metricsReads());
        reads = metricsReads();
        cb.getValue().onConfigurationChanged(new android.content.res.Configuration());
        assertEquals(reads + 1, metricsReads());
        reads = metricsReads();
        ui.now += AndroidDisplayEnvironment.RESAMPLE_INTERVAL_MS;
        env.requestResample();
        ui.drain();
        assertEquals("a pull-driven request refreshes the display facts", reads + 1, metricsReads());
        assertNotNull(layout.getValue());
    }

    @Test
    public void detachUnregistersTheSystemListeners() {
        env.bindSurface("main", view);
        final ArgumentCaptor<View.OnAttachStateChangeListener> attach = ArgumentCaptor.forClass(View.OnAttachStateChangeListener.class);
        verify(view).addOnAttachStateChangeListener(attach.capture());
        attached = false;
        attach.getValue().onViewDetachedFromWindow(view);
        verify(displayManager).unregisterDisplayListener(any(android.hardware.display.DisplayManager.DisplayListener.class));
        verify(context).unregisterComponentCallbacks(any(android.content.ComponentCallbacks.class));
    }

    @Test
    public void aSamplingFailureMeansUnknown() {
        env.bindSurface("main", view);
        doAnswer(i -> {
            throw new IllegalStateException("x");
        }).when(view).getLocationOnScreen(any(int[].class));
        final ArgumentCaptor<ViewTreeObserver.OnPreDrawListener> pre = ArgumentCaptor.forClass(ViewTreeObserver.OnPreDrawListener.class);
        verify(observer).addOnPreDrawListener(pre.capture());
        pre.getValue().onPreDraw();
        assertNull(env.surfaceSample("main"));
    }

    @Test
    public void unbindStopsSamplingAndRebindingReplacesTheOldBinding() {
        env.bindSurface("main", view);
        env.unbindSurface("main", view);
        assertNull(env.surfaceSample("main"));
        verify(view).removeOnAttachStateChangeListener(any());
        env.bindSurface("main", view);
        final View other = mock(View.class);
        when(other.isAttachedToWindow()).thenReturn(false);
        env.bindSurface("main", other);
        verify(view, org.mockito.Mockito.times(2)).removeOnAttachStateChangeListener(any());
        assertNull(env.surfaceSample("main"));
    }

    @Test
    public void unbindingADifferentViewDoesNothing() {
        env.bindSurface("main", view);
        env.unbindSurface("main", mock(View.class));
        assertNotNull(env.surfaceSample("main"));
    }

    @Test
    public void bindingFromAnotherThreadHopsToTheUiThread() {
        ui.onUi = false;
        env.bindSurface("main", view);
        assertNull(env.surfaceSample("main"));
        assertEquals(1, ui.posted.size());
        ui.drain();
        assertNotNull(env.surfaceSample("main"));
    }

    @Test
    public void requestResampleIsPostedToTheUiThreadAndThrottled() {
        env.bindSurface("main", view);
        origin[0] = 55;
        env.requestResample();
        assertEquals(1, ui.posted.size());
        env.requestResample(); // same instant: throttled
        assertEquals(1, ui.posted.size());
        ui.now += AndroidDisplayEnvironment.RESAMPLE_INTERVAL_MS - 1;
        env.requestResample();
        assertEquals(1, ui.posted.size());
        assertEquals("not applied until the UI thread runs it", 7, env.surfaceSample("main").x);
        ui.drain();
        assertEquals(55, env.surfaceSample("main").x);
        ui.now += AndroidDisplayEnvironment.RESAMPLE_INTERVAL_MS;
        env.requestResample();
        assertEquals(1, ui.posted.size());
        verify(view, never()).getResources();
    }
}
