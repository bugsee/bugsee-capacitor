package com.bugsee.capacitor;

/** Native to JS events. Implementations may be called from any thread. */
interface EventEmitter {
    /** Event {@code lifecycle}: name with the SDK prefix already stripped; data is JSON text or null. */
    void emitLifecycle(String name, String dataJson);

    /** Event {@code dataRequest} (A41): the request, the native wall clock when it was made, and where the web view sits. */
    void emitDataRequest(String id, String type, long emittedAt, DataRequestBroker.Placement placement);

    /** Whether JS currently has a listener for that event name. */
    boolean hasListeners(String event);
}
