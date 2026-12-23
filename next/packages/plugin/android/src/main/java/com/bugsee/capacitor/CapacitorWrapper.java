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

    // Report handlers (A50): with no JS handler for the phase this completes at once and edits nothing. Otherwise the pipeline asks JS, strips on a
    // failure, and completes the SDK's callback exactly once without blocking it.
    @Override
    public void onBeforeReportCreated(final Report report, final boolean isTerminating,
                                      final Runnable completionCallback) {
        runtime.reportHandlers.dispatch(false, report, isTerminating, completionCallback, Thread.currentThread().getName());
    }

    @Override
    public void onAfterReportCreated(final Report report, final boolean isTerminating,
                                     final Runnable completionCallback) {
        runtime.reportHandlers.dispatch(true, report, isTerminating, completionCallback, Thread.currentThread().getName());
    }
}
