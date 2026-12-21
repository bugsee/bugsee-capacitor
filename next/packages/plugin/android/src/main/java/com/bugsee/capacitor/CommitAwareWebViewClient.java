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

    /**
     * Marks the start as dispatched by THIS client while Capacitor forwards it to the page listener: only
     * then will a commit follow. A start that reaches the listener without passing here comes from a
     * client installed directly on the WebView (Capacitor's cached client may still be ours), so the glue
     * bumps at once.
     */
    @Override
    public void onPageStarted(final WebView view, final String url, final android.graphics.Bitmap favicon) {
        glue.commitClientStarting(true);
        try {
            super.onPageStarted(view, url, favicon);
        } finally {
            glue.commitClientStarting(false);
        }
    }

    @Override
    public void onPageCommitVisible(final WebView view, final String url) {
        super.onPageCommitVisible(view, url);
        glue.onDocumentCommitted();
    }
}
