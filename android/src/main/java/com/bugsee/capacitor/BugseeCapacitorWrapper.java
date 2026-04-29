package com.bugsee.capacitor;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.bugsee.library.contracts.common.DataRequestResultCallback;
import com.bugsee.library.contracts.internal.BugseeWrapper;

/**
 * Implementation of the {@link BugseeWrapper} contract that every wrapping
 * SDK (Unity, React Native, Flutter, Capacitor, …) must supply to the
 * underlying Bugsee Android SDK 7.x. Identifies the wrapping layer to
 * the SDK and acts as a hook for the SDK to request platform-specific
 * data via {@link #requestData}.
 *
 * The Capacitor wrapper does not currently produce any custom data
 * sources from the JS side, so {@code requestData} resolves with
 * {@code null} for every type — the SDK falls back to its native
 * defaults (which is what we want for a hybrid WebView app).
 */
final class BugseeCapacitorWrapper implements BugseeWrapper {

    @NonNull
    @Override
    public String getWrapperType() {
        return "capacitor";
    }

    @NonNull
    @Override
    public String getWrapperVersion() {
        return BugseePluginVersion.VERSION;
    }

    @Override
    public void requestData(@NonNull final String dataType,
                            @NonNull final DataRequestResultCallback callback) {
        // No JS-side data sources are exposed today (view hierarchy,
        // screenshots, etc. are captured natively against the WebView).
        // Returning null tells the SDK "use your built-in source for
        // this data type".
        callback.onResult(null);
    }
}
