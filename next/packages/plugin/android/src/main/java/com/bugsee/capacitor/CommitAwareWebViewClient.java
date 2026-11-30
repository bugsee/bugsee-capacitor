package com.bugsee.capacitor;

import android.webkit.WebView;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

/**
 * A stock Capacitor {@link BridgeWebViewClient} plus the document-commit callback (API 23+), which
 * Capacitor 6.2.4 neither overrides nor exposes through {@code WebViewListener}. Installed by the
 * plugin only when the current client is exactly {@code BridgeWebViewClient} (a host that
 * customised its client keeps it and gets the weaker page-start mode; see
 * {@link BridgeGlue#setCommitHook}).
 */
final class CommitAwareWebViewClient extends BridgeWebViewClient {
    private final BridgeGlue glue;

    CommitAwareWebViewClient(final Bridge bridge, final BridgeGlue glue) {
        super(bridge);
        this.glue = glue;
    }

    /**
     * Whether document commits are being delivered RIGHT NOW: API 23+ and the bridge's CURRENT
     * client is ours. Evaluated at every use, never cached, because other plugins or host code can
     * call {@code bridge.setWebViewClient(...)} at any time and silently remove our callback.
     */
    static boolean isActive(final BridgeWebViewClient current, final int sdkInt) {
        return sdkInt >= 23 && current instanceof CommitAwareWebViewClient;
    }

    @Override
    public void onPageCommitVisible(final WebView view, final String url) {
        super.onPageCommitVisible(view, url);
        glue.onDocumentCommitted();
    }
}
