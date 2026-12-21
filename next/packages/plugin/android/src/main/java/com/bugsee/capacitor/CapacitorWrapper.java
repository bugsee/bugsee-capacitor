package com.bugsee.capacitor;

import com.bugsee.library.contracts.common.DataRequestResultCallback;
import com.bugsee.library.contracts.internal.BugseeWrapper;
import com.bugsee.library.contracts.internal.BugseeWrapperChannel;
import com.bugsee.library.contracts.reporting.Report;

import java.util.Map;

/**
 * The wrapper object registered with {@code Bugsee.setWrapper}. It is thin on purpose: the SDK
 * may retain it and a new one is built on every identity
 * refinement, so everything that must survive (secure-rectangle state, pending data requests,
 * the stored channel) lives in {@link WrapperRuntime}, not here. It holds no Activity, Fragment
 * or View.
 */
final class CapacitorWrapper implements BugseeWrapper {
    private final WrapperIdentity identity;
    private final WrapperRuntime runtime;

    CapacitorWrapper(final WrapperIdentity identity, final WrapperRuntime runtime) {
        this.identity = identity;
        this.runtime = runtime;
    }


    @Override
    public String getWrapperVersion() {
        return identity.version;
    }


    @Override
    public String getWrapperBuild() {
        return identity.build;
    }


    @Override
    public String getWrapperType() {
        return identity.type;
    }


    @Override
    public Map<String, String> getContext() {
        return identity.context;
    }

    @Override
    public void requestData(final String dataType, final DataRequestResultCallback callback) {
        runtime.data.request(dataType, callback);
    }

    @Override
    public void onLifecycleEvent(final String eventType, final Object data) {
        try {
            runtime.hub.lifecycle(LifecycleNames.strip(eventType), EmitterHub.toJsonText(data));
        } catch (final Throwable t) {
            Diag.failure("onLifecycleEvent", t.getClass());
        }
    }

    @Override
    public void onWrapperChannelAvailable(final BugseeWrapperChannel channel) {
        // Store and return; do no work in this callback.
        runtime.registry.onChannel(this, channel);
    }


    @Override
    public int[] getSecureRectangles(final int display) {
        return runtime.secure.serve(display);
    }

    // Report handlers: phase 1 is pass-through. The completion callback is ALWAYS called;
    // no edit to the report is made.
    @Override
    public void onBeforeReportCreated(final Report report, final boolean isTerminating,
                                      final Runnable completionCallback) {
        complete(completionCallback);
    }

    @Override
    public void onAfterReportCreated(final Report report, final boolean isTerminating,
                                     final Runnable completionCallback) {
        complete(completionCallback);
    }

    private static void complete(final Runnable completionCallback) {
        if (completionCallback == null) {
            return;
        }
        try {
            completionCallback.run();
        } catch (final Throwable t) {
            Diag.failure("reportHandler.complete", t.getClass());
        }
    }
}
