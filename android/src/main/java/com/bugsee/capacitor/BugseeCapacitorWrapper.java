package com.bugsee.capacitor;

import android.webkit.WebView;

import androidx.annotation.NonNull;

import com.bugsee.library.contracts.common.DataRequestResultCallback;
import com.bugsee.library.contracts.internal.BugseeWrapper;
import com.getcapacitor.Bridge;

import org.json.JSONException;
import org.json.JSONTokener;

/**
 * Implementation of the {@link BugseeWrapper} contract that every wrapping
 * SDK (Unity, React Native, Flutter, Capacitor, …) must supply to the
 * underlying Bugsee Android SDK 7.x. Identifies the wrapping layer to
 * the SDK and acts as a hook for the SDK to request platform-specific
 * data via {@link #requestData}.
 *
 * <p>The only data type the Capacitor wrapper handles today is
 * {@code "vh"} (view hierarchy) — for a hybrid app the meaningful
 * hierarchy is the WebView's DOM, which we serialize via
 * {@link WebView#evaluateJavascript}. The SDK enforces a 500&nbsp;ms
 * timeout on the response, after which it gives up; an
 * {@code evaluateJavascript} round-trip on the main thread is well
 * under budget.
 */
final class BugseeCapacitorWrapper implements BugseeWrapper {

    private static final String VH_DATA_TYPE = "vh";

    /**
     * Walks the entire document and emits a JSON tree carrying only
     * structural data — tag, id, classes, computed bounding rect,
     * scroll offsets, visibility, display, z-index, and recursive
     * children.
     *
     * <p>Input/textarea/contenteditable values are deliberately NOT
     * captured. They can hold sensitive data (passwords, credit-card
     * numbers, CVCs, free-form PII) that even a per-input-type
     * sanitiser would not catch generically, and free-form text can
     * trivially balloon the view-hierarchy payload past anything
     * useful for a bug report. If you need a specific value in
     * reports, attach it explicitly via {@code Bugsee.setAttribute}
     * or {@code Bugsee.event} after redacting.
     */
    private static final String VH_CAPTURE_SCRIPT =
        "(function(){"
        + "function s(n){"
        +   "if(!n||n.nodeType!==1)return null;"
        +   "var r=n.getBoundingClientRect();"
        +   "var cs=window.getComputedStyle(n);"
        +   "var o={"
        +     "tag:n.tagName,"
        +     "id:n.id||null,"
        +     "cls:n.className&&typeof n.className==='string'?n.className:null,"
        +     "x:Math.round(r.left),y:Math.round(r.top),"
        +     "w:Math.round(r.width),h:Math.round(r.height),"
        +     "sx:n.scrollLeft||0,sy:n.scrollTop||0,"
        +     "vis:cs.visibility,disp:cs.display,"
        +     "z:cs.zIndex==='auto'?null:parseInt(cs.zIndex,10)"
        +   "};"
        +   "var ch=[];"
        +   "for(var i=0;i<n.children.length;i++){"
        +     "var c=s(n.children[i]);"
        +     "if(c)ch.push(c);"
        +   "}"
        +   "if(ch.length)o.children=ch;"
        +   "return o;"
        + "}"
        + "try{return JSON.stringify(s(document.documentElement));}"
        + "catch(e){return null;}"
        + "})();";

    private final BugseePlugin plugin;

    BugseeCapacitorWrapper(@NonNull final BugseePlugin plugin) {
        this.plugin = plugin;
    }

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
        if (VH_DATA_TYPE.equals(dataType)) {
            captureViewHierarchy(callback);
            return;
        }

        // Unknown / unsupported type — let the SDK fall back to its
        // native default (which is what we want for a hybrid WebView app).
        callback.onResult(null);
    }

    private void captureViewHierarchy(@NonNull final DataRequestResultCallback callback) {
        final Bridge bridge;
        try {
            bridge = plugin.getBridge();
        } catch (Throwable t) {
            callback.onResult(null);
            return;
        }
        if (bridge == null) {
            callback.onResult(null);
            return;
        }

        final WebView webView = bridge.getWebView();
        if (webView == null) {
            callback.onResult(null);
            return;
        }

        // WebView APIs are main-thread only; evaluateJavascript's callback
        // also lands on the main thread. The SDK's 500 ms timeout is
        // measured from when it queued the request, so post directly
        // (no nested handlers).
        webView.post(() -> {
            try {
                webView.evaluateJavascript(VH_CAPTURE_SCRIPT, value -> {
                    callback.onResult(unwrapJsString(value));
                });
            } catch (Throwable t) {
                callback.onResult(null);
            }
        });
    }

    /**
     * Unwraps the JSON-encoded result {@link WebView#evaluateJavascript}
     * delivers to its callback (a string expression evaluates to e.g.
     * {@code "\"<json>\""} — a quoted, escaped JSON string literal).
     */
    private static String unwrapJsString(final String value) {
        if (value == null || "null".equals(value)) {
            return null;
        }
        try {
            Object decoded = new JSONTokener(value).nextValue();
            if (decoded instanceof String) {
                return ((String) decoded).isEmpty() ? null : (String) decoded;
            }
        } catch (JSONException ignored) {}
        return value;
    }
}
