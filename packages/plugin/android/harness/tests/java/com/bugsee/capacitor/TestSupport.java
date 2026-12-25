package com.bugsee.capacitor;

import com.bugsee.library.contracts.internal.BugseeWrapper;
import com.bugsee.library.contracts.internal.BugseeWrapperChannel;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;

import static org.mockito.Mockito.mock;

/** Shared fakes. No test here launches the real SDK. */
final class TestSupport {
    private TestSupport() {}

    /** Mutable display environment. {@code sample == null} is an unknown origin. */
    static final class FakeEnv implements DisplayEnvironment {
        SurfaceSample sample = new SurfaceSample(0, 0, 0, 1000, 2000, 1.0);
        final java.util.Map<String, SurfaceSample> perSurface = new java.util.HashMap<>();
        boolean throwOnSample;
        int resampleRequests;

        @Override
        public SurfaceSample surfaceSample(final String surface) {
            if (throwOnSample) {
                throw new IllegalStateException("boom");
            }
            return perSurface.containsKey(surface) ? perSurface.get(surface) : sample;
        }

        @Override
        public void requestResample() {
            resampleRequests++;
        }

        void origin(final int x, final int y) {
            sample = new SurfaceSample(x, y, sample.display, sample.width, sample.height, sample.density);
        }

        void size(final int w, final int h) {
            sample = new SurfaceSample(sample.x, sample.y, sample.display, w, h, sample.density);
        }

        void density(final double d) {
            sample = new SurfaceSample(sample.x, sample.y, sample.display, sample.width, sample.height, d);
        }
    }

    /** A placement source that always knows where the web view sits. */
    static final DataRequestBroker.PlacementSource PLACED = () -> new DataRequestBroker.Placement(3, 7, 1.0, 2.0, 0.005, 0);

    /** Emitter with a switchable listener set. */
    static class FakeEmitter implements EventEmitter {
        final List<String> lifecycleNames = new ArrayList<>();
        /** The run counter (A54) each lifecycle event carried. */
        final List<Long> lifecycleRuns = new ArrayList<>();
        final List<String> lifecycleData = new ArrayList<>();
        final List<String[]> requests = new ArrayList<>();
        /** One per request: {@code emittedAt} and the placement the event carried. */
        final List<Long> emittedAt = new ArrayList<>();
        final List<DataRequestBroker.Placement> placements = new ArrayList<>();
        /** One per report-handler delivery (A52): handle, phase, report id, type, then the deadline as text. */
        final List<String[]> handlerEvents = new ArrayList<>();
        boolean listening = true;
        boolean throwOnRequest;

        @Override
        public void emitLifecycle(final String name, final String dataJson, final long run) {
            lifecycleRuns.add(run);
            lifecycleNames.add(name);
            lifecycleData.add(dataJson);
        }

        @Override
        public void emitDataRequest(final String id, final String type, final long at, final DataRequestBroker.Placement placement) {
            if (throwOnRequest) {
                throw new IllegalStateException("x");
            }
            requests.add(new String[] {id, type});
            emittedAt.add(at);
            placements.add(placement);
        }

        @Override
        public void emitReportHandler(final String handle, final String phase, final String reportId, final String type, final long deadlineMs) {
            if (throwOnRequest) {
                throw new IllegalStateException("x");
            }
            handlerEvents.add(new String[] {handle, phase, reportId, type, Long.toString(deadlineMs)});
        }

        @Override
        public boolean hasListeners(final String event) {
            return listening;
        }
    }

    /** Sink that behaves like the SDK: hands the registered wrapper a FRESH channel synchronously. */
    static final class FakeSdk implements WrapperRegistry.Sink {
        final List<BugseeWrapper> wrappers = new ArrayList<>();
        final List<BugseeWrapperChannel> channels = new ArrayList<>();
        RuntimeException failWith;

        @Override
        public void setWrapper(final BugseeWrapper wrapper) {
            if (failWith != null) {
                throw failWith;
            }
            final BugseeWrapperChannel channel = mock(BugseeWrapperChannel.class);
            wrappers.add(wrapper);
            channels.add(channel);
            wrapper.onWrapperChannelAvailable(channel);
        }

        BugseeWrapperChannel lastChannel() {
            return channels.get(channels.size() - 1);
        }
    }

    static WrapperRuntime runtime(final FakeEnv env, final FakeSdk sdk) {
        return new WrapperRuntime(env, sdk);
    }

    static File pluginAndroidDir() {
        final String dir = System.getProperty("bugsee.pluginAndroidDir");
        if (dir == null) {
            throw new AssertionError("system property bugsee.pluginAndroidDir is not set");
        }
        return new File(dir);
    }

    static File pluginDir() {
        final String dir = System.getProperty("bugsee.pluginDir");
        if (dir == null) {
            throw new AssertionError("system property bugsee.pluginDir is not set");
        }
        return new File(dir);
    }

    static String read(final File file) {
        try {
            return new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8);
        } catch (final IOException e) {
            throw new AssertionError("cannot read " + file);
        }
    }
}
