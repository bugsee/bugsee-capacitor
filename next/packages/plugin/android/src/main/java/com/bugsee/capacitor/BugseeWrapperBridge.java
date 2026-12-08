package com.bugsee.capacitor;

import android.content.Context;

import com.bugsee.library.Bugsee;
import com.bugsee.library.contracts.common.Callback1;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.Serializable;
import java.util.Map;

/**
 * Capacitor plugin {@code BugseeWrapperBridge}: the JS to native side of the bridge contract
 * (next/docs/bridge-contract.md). Pure adapter: all behaviour is in {@link BridgeGlue}. Rejects
 * carry a stable code only, never a message.
 */
@CapacitorPlugin(name = "BugseeWrapperBridge")
public class BugseeWrapperBridge extends Plugin {
    private final WrapperRuntime runtime = WrapperRuntime.get();

    private final BridgeGlue glue = new BridgeGlue(
            runtime,
            new BridgeOps(runtime, new ChannelBridge(runtime.registry, Bugsee::getExchangeFactory), new BridgeOps.SdkPort() {
                @Override
                public void launch(final Context context, final String token, final Map<String, Serializable> options,
                                   final Callback1<Boolean> done) {
                    Bugsee.launch(context, token, options, done);
                }

                @Override
                public void stop(final Runnable done) {
                    Bugsee.stop(done);
                }

                @Override
                public void deleteCollectedData(final boolean includingIntermediate, final boolean includingBundles,
                                                final Callback1<Boolean> done) {
                    Bugsee.deleteCollectedDataOnDevice(includingIntermediate, includingBundles, done);
                }
            }),
            new BridgeGlue.Host() {
                @Override
                public void notifyListeners(final String event, final Map<String, Object> payload) {
                    final JSObject data = new JSObject();
                    for (final Map.Entry<String, Object> entry : payload.entrySet()) {
                        data.put(entry.getKey(), entry.getValue() == null ? JSONObject.NULL : entry.getValue());
                    }
                    BugseeWrapperBridge.this.notifyListeners(event, data);
                }

                @Override
                public boolean hasListeners(final String event) {
                    return BugseeWrapperBridge.this.hasListeners(event);
                }

            });

    /** Set in load(); the bridge replaces its listener list after load(), so every call re-checks (cheap once done). */
    private volatile PageListenerRegistration pageListener;

    private void ensurePageListener() {
        final PageListenerRegistration registration = pageListener;
        if (registration != null) {
            registration.ensureRegistered();
        }
    }

    @Override
    public void load() {
        final AndroidDisplayEnvironment environment = WrapperRuntime.androidEnvironment();
        try {
            environment.bindSurface(BridgeGlue.MAIN_SURFACE, getBridge().getWebView());
            // Capacitor replaces the bridge's listener list after load(): register again after construction.
            pageListener = new PageListenerRegistration(new PageListenerRegistration.Target() {
                @Override
                public void add(final com.getcapacitor.WebViewListener l) {
                    getBridge().addWebViewListener(l);
                }

                @Override
                public void remove(final com.getcapacitor.WebViewListener l) {
                    getBridge().removeWebViewListener(l);
                }
            }, new PageListener(glue), glue, new AndroidUiThread());
            pageListener.onLoad();
            // A25: bump the page at document commit. Capacitor 6.2.4 has no commit hook, so a stock
            // BridgeWebViewClient is swapped for one that has it (API 23+). A customised client is
            // left alone and the weaker page-start mode applies.
            final com.getcapacitor.BridgeWebViewClient current = getBridge().getWebViewClient();
            if (android.os.Build.VERSION.SDK_INT >= 23 && current != null
                    && current.getClass() == com.getcapacitor.BridgeWebViewClient.class) {
                getBridge().setWebViewClient(new CommitAwareWebViewClient(getBridge(), glue));
            }
            // Re-evaluated at every use: someone may replace the client after load.
            glue.setCommitProbe(() -> CommitAwareWebViewClient.isActive(getBridge().getWebViewClient(),
                    android.os.Build.VERSION.SDK_INT));
        } catch (final Throwable t) {
            Diag.failure("load", t.getClass());
        }
        glue.onLoad();
    }

    @Override
    protected void handleOnDestroy() {
        glue.onDestroy();
        try {
            WrapperRuntime.androidEnvironment().unbindSurface(BridgeGlue.MAIN_SURFACE, getBridge().getWebView());
        } catch (final Throwable t) {
            Diag.failure("destroy", t.getClass());
        }
    }

    @Override
    @PluginMethod(returnType = PluginMethod.RETURN_NONE)
    public void addListener(final PluginCall call) {
        ensurePageListener();
        super.addListener(call);
        glue.onListenerAdded(call.getString("eventName"));
    }

    @PluginMethod
    public void setWrapperInfo(final PluginCall call) {
        ensurePageListener();
        glue.setWrapperInfo(new CallAdapter(call));
    }

    @PluginMethod
    public void getStatus(final PluginCall call) {
        ensurePageListener();
        glue.getStatus(new CallAdapter(call));
    }

    @PluginMethod
    public void launch(final PluginCall call) {
        ensurePageListener();
        glue.launch(getContext() == null ? null : getContext().getApplicationContext(), new CallAdapter(call));
    }

    @PluginMethod
    public void stop(final PluginCall call) {
        ensurePageListener();
        glue.stop(new CallAdapter(call));
    }

    @PluginMethod
    public void deleteCollectedDataOnDevice(final PluginCall call) {
        ensurePageListener();
        glue.deleteCollectedDataOnDevice(new CallAdapter(call));
    }

    @PluginMethod
    public void channelLog(final PluginCall call) {
        ensurePageListener();
        glue.channelLog(new CallAdapter(call));
    }

    @PluginMethod
    public void channelNetworkEvent(final PluginCall call) {
        ensurePageListener();
        glue.channelNetworkEvent(new CallAdapter(call));
    }

    @PluginMethod
    public void channelBreadcrumb(final PluginCall call) {
        ensurePageListener();
        glue.channelBreadcrumb(new CallAdapter(call));
    }

    @PluginMethod
    public void channelNow(final PluginCall call) {
        ensurePageListener();
        glue.channelNow(new CallAdapter(call));
    }

    @PluginMethod
    public void dataReply(final PluginCall call) {
        ensurePageListener();
        glue.dataReply(new CallAdapter(call));
    }

    @PluginMethod
    public void publishSecureRectangles(final PluginCall call) {
        ensurePageListener();
        glue.publishSecureRectangles(new CallAdapter(call));
    }

    @PluginMethod
    public void releaseSecureSurface(final PluginCall call) {
        ensurePageListener();
        glue.releaseSecureSurface(new CallAdapter(call));
    }

    @PluginMethod
    public void wrapperReady(final PluginCall call) {
        ensurePageListener();
        glue.wrapperReady(new CallAdapter(call));
    }

    /** PluginCall to {@link BridgeGlue.Call}. */
    private static final class CallAdapter implements BridgeGlue.Call {
        private final PluginCall call;

        CallAdapter(final PluginCall call) {
            this.call = call;
        }

        @Override
        public Object opt(final String key) {
            return call.getData().opt(key);
        }

        @Override
        public void resolve() {
            call.resolve();
        }

        @Override
        public void resolveWith(final Map<String, Object> values) {
            final JSObject result = new JSObject();
            for (final Map.Entry<String, Object> entry : values.entrySet()) {
                result.put(entry.getKey(), entry.getValue());
            }
            call.resolve(result);
        }

        @Override
        public void rejectCode(final String code) {
            // Code only: the message argument is null on purpose.
            call.reject(null, code);
        }
    }
}
