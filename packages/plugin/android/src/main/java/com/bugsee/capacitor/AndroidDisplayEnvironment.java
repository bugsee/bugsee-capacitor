package com.bugsee.capacitor;

import android.content.ComponentCallbacks;
import android.content.Context;
import android.content.res.Configuration;
import android.hardware.display.DisplayManager;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.View;
import android.view.ViewTreeObserver;

import java.lang.ref.WeakReference;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Real-device {@link DisplayEnvironment}. A bound surface is SAMPLED on the UI thread (per-frame position
 * on pre-draw; display metrics on layout, configuration and DisplayListener events, attach/detach, and a throttled re-sample requested by every SDK pull)
 * into a volatile snapshot: on-screen origin, display id, real display size and density. The
 * serving side reads only that snapshot and never touches a View or a display service
 * (amendments A9, A19). A detached or never-sampled view yields no sample, which the provider
 * treats as an unknown origin (fail closed). Views are held WEAKLY so that no View is leaked
 * into long-lived wrapper state.
 *
 * <p>Needs a device to confirm (see the work package report): that the callbacks plus the
 * pull-driven re-sample keep the sample within one pull of the truth across system-UI, freeform
 * and DeX window moves.
 */
final class AndroidDisplayEnvironment implements DisplayEnvironment {
    /** Minimum spacing between pull-driven re-samples. */
    static final long RESAMPLE_INTERVAL_MS = 100L;

    /** Display facts, refreshed only on layout, configuration, display events and re-sample requests. */
    private static final class DisplayInfo {
        final int id;
        final int width;
        final int height;
        final double density;

        DisplayInfo(final int id, final int width, final int height, final double density) {
            this.id = id;
            this.width = width;
            this.height = height;
            this.density = density;
        }
    }

    /** One bound view; every method except {@link #read()} runs on the UI thread. */
    static final class Binding implements ViewTreeObserver.OnPreDrawListener,
            ViewTreeObserver.OnGlobalLayoutListener, View.OnAttachStateChangeListener {
        final WeakReference<View> view;
        private final int[] location = new int[2];
        private volatile SurfaceSample sample;
        private DisplayInfo info;
        private ViewTreeObserver observing;
        private Context registeredOn;
        private DisplayManager displayManager;

        private final DisplayManager.DisplayListener displayListener = new DisplayManager.DisplayListener() {
            @Override
            public void onDisplayAdded(final int displayId) {
                resample();
            }

            @Override
            public void onDisplayRemoved(final int displayId) {
                resample();
            }

            @Override
            public void onDisplayChanged(final int displayId) {
                resample();
            }
        };

        private final ComponentCallbacks configurationCallbacks = new ComponentCallbacks() {
            @Override
            public void onConfigurationChanged(final Configuration newConfig) {
                resample();
            }

            @Override
            public void onLowMemory() {
            }
        };

        Binding(final View view) {
            this.view = new WeakReference<>(view);
        }

        SurfaceSample read() {
            return sample;
        }

        void start(final View v) {
            v.addOnAttachStateChangeListener(this);
            if (v.isAttachedToWindow()) {
                onViewAttachedToWindow(v);
            }
        }

        void stop(final View v) {
            v.removeOnAttachStateChangeListener(this);
            onViewDetachedFromWindow(v);
        }

        @Override
        public void onViewAttachedToWindow(final View v) {
            observe(v.getViewTreeObserver());
            registerSystemListeners(v);
            refreshDisplay(v);
            update(v);
        }

        @Override
        public void onViewDetachedFromWindow(final View v) {
            unobserve();
            unregisterSystemListeners();
            info = null;
            sample = null; // detached: unknown
        }

        /** Per frame: only the position is re-read; display metrics are cached. */
        @Override
        public boolean onPreDraw() {
            final View v = view.get();
            if (v == null) {
                sample = null;
            } else {
                update(v);
            }
            return true;
        }

        /**
         * A layout pass: only the POSITION is re-read. Display facts change on configuration changes,
         * DisplayListener events and pull-driven re-samples, which refresh them themselves; the
         * display service is queried here only when there is no display sample yet.
         */
        @Override
        public void onGlobalLayout() {
            final View v = view.get();
            if (v == null) {
                sample = null;
            } else {
                update(v); // refreshes the display itself when info == null (first sample)
            }
        }

        /** Configuration change, display event or a pull-driven request: refresh everything. */
        void resample() {
            final View v = view.get();
            if (v == null) {
                sample = null;
            } else {
                refreshDisplay(v);
                update(v);
            }
        }

        private void registerSystemListeners(final View v) {
            unregisterSystemListeners();
            try {
                final Context context = v.getContext();
                if (context == null) {
                    return;
                }
                displayManager = (DisplayManager) context.getSystemService(Context.DISPLAY_SERVICE);
                if (displayManager != null) {
                    displayManager.registerDisplayListener(displayListener, null);
                }
                context.registerComponentCallbacks(configurationCallbacks);
                registeredOn = context;
            } catch (final Throwable t) {
                Diag.failure("registerSystemListeners", t.getClass());
            }
        }

        private void unregisterSystemListeners() {
            try {
                if (displayManager != null) {
                    displayManager.unregisterDisplayListener(displayListener);
                }
                if (registeredOn != null) {
                    registeredOn.unregisterComponentCallbacks(configurationCallbacks);
                }
            } catch (final Throwable t) {
                Diag.failure("unregisterSystemListeners", t.getClass());
            }
            displayManager = null;
            registeredOn = null;
        }

        private void observe(final ViewTreeObserver observer) {
            unobserve();
            observing = observer;
            observer.addOnPreDrawListener(this);
            observer.addOnGlobalLayoutListener(this);
        }

        private void unobserve() {
            if (observing != null && observing.isAlive()) {
                observing.removeOnPreDrawListener(this);
                observing.removeOnGlobalLayoutListener(this);
            }
            observing = null;
        }

        @SuppressWarnings("deprecation")
        private void refreshDisplay(final View v) {
            try {
                final Display display = v.isAttachedToWindow() ? v.getDisplay() : null;
                if (display == null) {
                    info = null;
                    return;
                }
                final DisplayMetrics metrics = new DisplayMetrics();
                display.getRealMetrics(metrics);
                info = new DisplayInfo(display.getDisplayId(), metrics.widthPixels, metrics.heightPixels, metrics.density);
            } catch (final Throwable t) {
                Diag.failure("refreshDisplay", t.getClass());
                info = null;
            }
        }

        private void update(final View v) {
            try {
                if (!v.isAttachedToWindow()) {
                    sample = null;
                    return;
                }
                if (info == null) {
                    refreshDisplay(v);
                }
                final DisplayInfo d = info;
                if (d == null) {
                    sample = null;
                    return;
                }
                v.getLocationOnScreen(location);
                final SurfaceSample current = sample;
                if (current == null || current.x != location[0] || current.y != location[1] || current.display != d.id
                        || current.width != d.width || current.height != d.height || current.density != d.density) {
                    sample = new SurfaceSample(location[0], location[1], d.id, d.width, d.height, d.density);
                }
            } catch (final Throwable t) {
                Diag.failure("surfaceSample", t.getClass());
                sample = null;
            }
        }
    }

    private final ConcurrentHashMap<String, Binding> bindings = new ConcurrentHashMap<>();
    private final UiThread ui;
    private volatile long lastResampleRequestMs = Long.MIN_VALUE / 2;

    AndroidDisplayEnvironment(final UiThread ui) {
        this.ui = ui;
    }

    /** Binds (or rebinds) a surface. Sampling starts on the UI thread. */
    void bindSurface(final String surface, final View view) {
        if (surface == null || view == null) {
            return;
        }
        runOnUi(() -> {
            final Binding previous = bindings.remove(surface);
            if (previous != null) {
                final View old = previous.view.get();
                if (old != null) {
                    previous.stop(old);
                }
            }
            final Binding binding = new Binding(view);
            bindings.put(surface, binding);
            binding.start(view);
        });
    }

    void unbindSurface(final String surface, final View expected) {
        runOnUi(() -> {
            final Binding binding = bindings.get(surface);
            if (binding != null && binding.view.get() == expected) {
                bindings.remove(surface);
                binding.stop(expected);
            }
        });
    }

    @Override
    public SurfaceSample surfaceSample(final String surface) {
        final Binding binding = bindings.get(surface);
        return binding == null ? null : binding.read();
    }

    @Override
    public void requestResample() {
        final long now = ui.nowMs();
        if (now - lastResampleRequestMs < RESAMPLE_INTERVAL_MS) {
            return;
        }
        lastResampleRequestMs = now;
        ui.post(() -> {
            for (final Binding binding : bindings.values()) {
                binding.resample();
            }
        });
    }

    private void runOnUi(final Runnable task) {
        if (ui.isCurrent()) {
            task.run();
        } else {
            ui.post(task);
        }
    }
}
