package com.bugsee.capacitor;

import com.bugsee.library.BugseeExtensionInitProviderBase;

/**
 * Registers the wrapper before the SDK can launch. Declared at initOrder 200 in
 * this library's manifest, so it runs before the core provider (100) and before
 * Application.onCreate. The name deliberately avoids {@code Bugsee<X>InitProvider}: the Bugsee
 * Gradle plugin strips providers it recognises by name (see ProviderNamingTest).
 *
 * <p>Registers type and version only; build is "unknown" and the context empty until JS refines
 * them through {@code setWrapperInfo}.
 */
public final class WrapperEarlyRegistrationProvider extends BugseeExtensionInitProviderBase {
    @Override
    protected boolean onExtensionCreate() {
        try {
            WrapperRuntime.get().registry.register(WrapperIdentity.initial());
        } catch (final Throwable t) {
            // A provider must never take the process down at startup.
            Diag.failure("earlyRegistration", t.getClass());
        }
        return false;
    }
}
