package com.bugsee.capacitor;

import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;

import com.getcapacitor.WebViewListener;

/**
 * Page navigation and renderer loss hooks (A10, A21, A25). Navigation start only bumps in the
 * fallback mode (no commit hook); the commit itself arrives through {@link CommitAwareWebViewClient}. Capacitor calls these only when the host's
 * WebViewClient is (or extends) its {@code BridgeWebViewClient}; a host that replaces the client
 * loses them. Kept as its own class so the wiring is unit-testable.
 *
 * <p>ASSUMPTION (UNVERIFIED on device, A24): the Capacitor WebView does not restore pages from a
 * back/forward cache, so every visible page goes through {@code onPageStarted}. If it does, the
 * restored page would carry a stale page token with no notification; the fix would be a restore
 * hook ({@code WebViewClient.onPageCommitVisible}, or a JS {@code pageshow} handler with
 * {@code event.persisted} calling into native) that calls {@link BridgeGlue#onPageStarted()}.
 */
final class PageListener extends WebViewListener {
    private final BridgeGlue glue;

    PageListener(final BridgeGlue glue) {
        this.glue = glue;
    }

    @Override
    public void onPageStarted(final WebView webView) {
        glue.onPageStarted();
    }

    /** Capacitor's {@code onPageFinished} hook (progress 100). */
    @Override
    public void onPageLoaded(final WebView webView) {
        glue.onPageLoaded();
    }

    @Override
    public boolean onRenderProcessGone(final WebView webView, final RenderProcessGoneDetail detail) {
        glue.onRendererGone();
        return false;
    }
}
