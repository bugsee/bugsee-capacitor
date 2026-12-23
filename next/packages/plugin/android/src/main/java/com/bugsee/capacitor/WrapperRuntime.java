package com.bugsee.capacitor;

import com.bugsee.library.Bugsee;

/**
 * Process-wide state the wrapper needs, held OUTSIDE any wrapper object: the
 * wrapper is replaced on every identity refinement; secure rectangles, pending data requests and
 * the stored channel must survive that.
 */
final class WrapperRuntime {
    final EmitterHub hub;
    final DataRequestBroker data;
    final SecureRectangleStore secure;
    final WrapperRegistry registry;
    final DisplayEnvironment environment;
    /** The one created report (A37) this process may hold; it lives here, outside the plugin instance, so a re-created plugin cannot start a second. */
    final CreatedReports createdReports = new CreatedReports();
    /** The open spans (A40) this process holds; outside the plugin instance for the same reason. */
    final SpanHandles spans = new SpanHandles();
    /** The app's JS report handler (A50): the phases it has and the deliveries in flight; outside the plugin instance, like the registry above. */
    final ReportHandlerPipeline reportHandlers;
    /**
     * The SDK run the queued error reports belong to (A30): a {@code stop} through any plugin instance bumps it. Process-wide because the lanes are
     * process-wide and a destroyed instance's queued reports are still filed, into the same SDK that a later instance stops.
     */
    final java.util.concurrent.atomic.AtomicInteger errorRun = new java.util.concurrent.atomic.AtomicInteger();

    WrapperRuntime(final DisplayEnvironment environment, final WrapperRegistry.Sink sink) {
        this.environment = environment;
        this.hub = new EmitterHub();
        this.data = new DataRequestBroker(hub, DataRequestBroker.mainSurface(environment));
        this.secure = new SecureRectangleStore(environment);
        this.reportHandlers = new ReportHandlerPipeline(new ReportHandlerState(), () -> secure.page(), hub::reportHandler, BridgeOps.deadlineScheduler());
        this.registry = new WrapperRegistry(sink, identity -> new CapacitorWrapper(identity, this));
    }

    private static final class Holder {
        static final AndroidDisplayEnvironment ENVIRONMENT = new AndroidDisplayEnvironment(new AndroidUiThread());
        static final WrapperRuntime INSTANCE = new WrapperRuntime(ENVIRONMENT, Bugsee::setWrapper);
    }

    static WrapperRuntime get() {
        return Holder.INSTANCE;
    }

    static AndroidDisplayEnvironment androidEnvironment() {
        return Holder.ENVIRONMENT;
    }
}
