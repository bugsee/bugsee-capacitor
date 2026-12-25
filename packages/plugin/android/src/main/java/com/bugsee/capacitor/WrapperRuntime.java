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
    /** The app's JS report handler (A52): the phases it has and the deliveries in flight; outside the plugin instance, like the registry above. */
    final ReportHandlerPipeline reportHandlers;
    /**
     * The SDK run the queued error reports belong to (A30): a {@code stop} through any plugin instance bumps it. Process-wide because the lanes are
     * process-wide and a destroyed instance's queued reports are still filed, into the same SDK that a later instance stops.
     */
    final java.util.concurrent.atomic.AtomicInteger errorRun = new java.util.concurrent.atomic.AtomicInteger();

    WrapperRuntime(final DisplayEnvironment environment, final WrapperRegistry.Sink sink) {
        this.environment = environment;
        this.hub = new EmitterHub();
        this.secure = new SecureRectangleStore(environment);
        this.data = new DataRequestBroker(hub, DataRequestBroker.mainSurface(environment), DataRequestBroker.DEADLINE_MS, System::currentTimeMillis, secure::page);
        this.reportHandlers = new ReportHandlerPipeline(new ReportHandlerState(), () -> secure.page(), hub::reportHandler, BridgeOps.deadlineScheduler());
        this.registry = new WrapperRegistry(sink, identity -> new CapacitorWrapper(identity, this));
    }

    /**
     * The JS layer is gone (or gave up) before it said ready, while the SDK is running held: give the hold up so a JS boot failure does
     * not leave the recording black for good (the hold has no time limit, so nothing else ends it). Fail safe: main is made UNKNOWN FIRST,
     * so from the first frame after the release the whole main display is masked (one display-bounds rectangle) until a page publishes a
     * valid set; nothing the page would have secured is exposed. Does nothing when the hold was released, was never watched (no native
     * launch started: a slow JS start keeps the hold) or the watch ended with a stop. An SDK that stopped on its own leaves the watch armed:
     * a later give-up then ends a hold that masks nothing, which is harmless (main stays masked). Never throws.
     *
     * @param bumpPage true when the caller did not start a new page generation itself: the generation is bumped here (which also marks main
     *                 unknown), so the caller can announce it and a page that is still alive republishes under the new number. Without it
     *                 a healthy page would never learn that main was masked.
     * @return the current page generation when the hold was given up now, else 0
     */
    int abandonStartupHold(final boolean bumpPage) {
        try {
            if (!registry.takeHoldWatch()) {
                return 0;
            }
            final int page;
            if (bumpPage) {
                page = secure.startNewPage(true); // a commit-mode copy of the old document's rectangles stays until its navigation commits
            } else {
                secure.markUnknown(SecureRectangleStore.MAIN_SURFACE);
                page = secure.page();
            }
            registry.requestReady();
            return page;
        } catch (final Throwable t) {
            Diag.failure("abandonHold", t.getClass());
            return 0;
        }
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
