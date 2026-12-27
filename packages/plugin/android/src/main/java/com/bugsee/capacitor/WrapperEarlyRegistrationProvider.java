package com.bugsee.capacitor;

import com.bugsee.library.BugseeExtensionInitProviderBase;

/**
 * Registers the wrapper before the SDK can launch. Declared at initOrder 200 in
 * this library's manifest, so it runs before the core provider (100) and before
 * Application.onCreate. The name deliberately avoids {@code Bugsee<X>InitProvider}: the Bugsee
 * Gradle plugin strips providers it recognises by name (see ProviderNamingTest).
 *
 * <p>Registers type and version, and the Capacitor runtime version in the context; build is "unknown" and the rest of the context empty
 * until JS refines them through {@code setWrapperInfo}.
 */
public final class WrapperEarlyRegistrationProvider extends BugseeExtensionInitProviderBase {
    @Override
    protected boolean onExtensionCreate() {
        try {
            // A52: the phases of a report handler JS set in the run before decide a report made before JS is up (a host that launches natively).
            final android.content.Context context = getContext();
            if (context != null) {
                WrapperRuntime.get().reportHandlers.state().attach(new PreferencesMarker(context.getApplicationContext() != null ? context.getApplicationContext() : context));
            }
        } catch (final Throwable t) {
            Diag.failure("earlyRegistration.reportHandler", t.getClass());
        }
        try {
            registerEarly(WrapperRuntime.get(), getContext());
        } catch (final Throwable t) {
            // A provider must never take the process down at startup (the runtime itself failing to come up lands here).
            Diag.failure("earlyRegistration", t.getClass());
        }
        return false;
    }

    /**
     * The facts native knows (the Capacitor runtime version the build recorded) and the first registration, whether or not JS ever runs.
     * Each step is guarded: a provider must never take the process down at startup.
     */
    static void registerEarly(final WrapperRuntime runtime, final android.content.Context context) {
        try {
            runtime.registry.setNativeFacts(CapacitorNativeVersion.facts(context));
        } catch (final Throwable t) {
            Diag.failure("earlyRegistration.facts", t.getClass());
        }
        try {
            runtime.registry.register(WrapperIdentity.initial());
        } catch (final Throwable t) {
            Diag.failure("earlyRegistration", t.getClass());
        }
    }
}
