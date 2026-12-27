package com.bugsee.capacitor;

import android.content.Context;

import com.bugsee.library.Bugsee;
import com.bugsee.library.contracts.common.Callback1;
import com.bugsee.library.contracts.options.IssueSeverity;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.Serializable;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Capacitor plugin {@code BugseeWrapperBridge}: the JS to native side of the bridge contract
 * (docs/bridge-contract.md). Pure adapter: all behaviour is in {@link BridgeGlue}. Rejects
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

                @Override
                public void setUserIdentifier(final String identifier) {
                    Bugsee.setUserIdentifier(identifier);
                }

                @Override
                public String getUserIdentifier() {
                    return Bugsee.getUserIdentifier();
                }

                @Override
                public void clearUserIdentifier() {
                    Bugsee.clearUserIdentifier();
                }

                @Override
                public void setAttribute(final String name, final Serializable value) {
                    Bugsee.setAttribute(name, value);
                }

                @Override
                public Object getAttribute(final String name) {
                    return Bugsee.getAttribute(name);
                }

                @Override
                public Map<String, ?> getLaunchOptions() {
                    final com.bugsee.library.contracts.options.OptionsContainer options = Bugsee.getLaunchOptions();
                    if (options == null) {
                        return null;
                    }
                    // The defaults with the options in effect laid over them, so the answer is the merged set either way.
                    return BridgeOps.mergeOptions(options.getDefaults(), options.toMap());
                }

                @Override
                public Map<String, ?> getHostLaunchOptions() {
                    return Bugsee.getHostLaunchOptions();
                }

                @Override
                public Map<String, ?> getAllAttributes() {
                    return Bugsee.getAllAttributes();
                }

                @Override
                public void clearAttribute(final String name) {
                    Bugsee.clearAttribute(name);
                }

                @Override
                public void clearAllAttributes() {
                    Bugsee.clearAllAttributes();
                }

                @Override
                public void event(final String name, final HashMap<String, Object> params) {
                    if (params == null) {
                        Bugsee.event(name);
                    } else {
                        Bugsee.event(name, params);
                    }
                }

                @Override
                public void logException(final Throwable throwable) {
                    Bugsee.logException(throwable);
                }

                @Override
                public void logException(final Throwable throwable, final String domain, final int skipFrames) {
                    Bugsee.logException(throwable, domain, skipFrames);
                }

                @Override
                public void logUnhandledException(final Throwable throwable) {
                    Bugsee.logUnhandledException(throwable, null);
                }

                @Override
                public void testCrash() {
                    Bugsee.testCrash();
                }

                @Override
                public void trace(final String name, final Object value) {
                    Bugsee.trace(name, value);
                }

                @Override
                public void upload(final String summary, final String description, final IssueSeverity severity,
                                   final List<String> labels, final boolean videoIncluded) {
                    final Map<String, Object> options = BridgeOps.uploadOptions(videoIncluded);
                    if (options == null) {
                        Bugsee.upload(summary, description, severity, labels);
                    } else {
                        // The per-call option of SDK 7.7.0: this report is made without the video.
                        Bugsee.upload(summary, description, severity, labels, options);
                    }
                }

                @Override
                public void showReportDialog(final String summary, final String description, final IssueSeverity severity,
                                             final ArrayList<String> labels) {
                    Bugsee.showReportDialog(summary, description, severity, labels);
                }

                @Override
                public void notify(final String title, final String body, final IssueSeverity severity, final Map<String, String> fields,
                                   final boolean urgent) {
                    Bugsee.notify(title, body, severity, fields, urgent);
                }

                @Override
                public void startBlackout() {
                    Bugsee.startBlackout();
                }

                @Override
                public void endBlackout() {
                    Bugsee.endBlackout();
                }

                @Override
                public boolean isBlackout() {
                    return Bugsee.isBlackout();
                }

                @Override
                public void createReport(final com.bugsee.library.contracts.reporting.ReportCreationListener listener) {
                    Bugsee.createReport(listener);
                }

                @Override
                public void uploadReport(final com.bugsee.library.contracts.reporting.Report report, final Callback1<Boolean> done) {
                    Bugsee.upload(report, done);
                }

                @Override
                public com.bugsee.library.contracts.performance.Transaction startTransaction(final String name, final String operation,
                                                                                            final Map<String, Object> attributes) {
                    return attributes == null ? Bugsee.startTransaction(name, operation) : Bugsee.startTransaction(name, operation, attributes);
                }

                @Override
                public void captureViewHierarchy() {
                    Bugsee.captureViewHierarchy();
                }

                @Override
                public void setReportColor(final String key, final int argb) {
                    Bugsee.getAppearance().setColor(key, Integer.valueOf(argb));
                }

                @Override
                public Integer getReportColor(final String key) {
                    return Bugsee.getAppearance().getColor(key);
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
            // Normally set by the early provider. A host that removed the provider gets the Capacitor version in the context from the next registration on.
            WrapperRuntime.get().registry.setNativeFactsIfAbsent(CapacitorNativeVersion.facts(getContext()));
        } catch (final Throwable t) {
            Diag.failure("load.facts", t.getClass());
        }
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
    public void startBlackout(final PluginCall call) {
        ensurePageListener();
        glue.startBlackout(new CallAdapter(call));
    }

    @PluginMethod
    public void endBlackout(final PluginCall call) {
        ensurePageListener();
        glue.endBlackout(new CallAdapter(call));
    }

    @PluginMethod
    public void isBlackout(final PluginCall call) {
        ensurePageListener();
        glue.isBlackout(new CallAdapter(call));
    }

    @PluginMethod
    public void captureViewHierarchy(final PluginCall call) {
        ensurePageListener();
        glue.captureViewHierarchy(new CallAdapter(call));
    }

    @PluginMethod
    public void setAppearance(final PluginCall call) {
        ensurePageListener();
        glue.setAppearance(new CallAdapter(call));
    }

    @PluginMethod
    public void getAppearance(final PluginCall call) {
        ensurePageListener();
        glue.getAppearance(new CallAdapter(call));
    }

    @PluginMethod
    public void setUserIdentifier(final PluginCall call) {
        ensurePageListener();
        glue.setUserIdentifier(new CallAdapter(call));
    }

    @PluginMethod
    public void getUserIdentifier(final PluginCall call) {
        ensurePageListener();
        glue.getUserIdentifier(new CallAdapter(call));
    }

    @PluginMethod
    public void clearUserIdentifier(final PluginCall call) {
        ensurePageListener();
        glue.clearUserIdentifier(new CallAdapter(call));
    }

    @PluginMethod
    public void setAttribute(final PluginCall call) {
        ensurePageListener();
        glue.setAttribute(new CallAdapter(call));
    }

    @PluginMethod
    public void getAttribute(final PluginCall call) {
        ensurePageListener();
        glue.getAttribute(new CallAdapter(call));
    }

    @PluginMethod
    public void getAllAttributes(final PluginCall call) {
        ensurePageListener();
        glue.getAllAttributes(new CallAdapter(call));
    }

    @PluginMethod
    public void getLaunchOptions(final PluginCall call) {
        ensurePageListener();
        glue.getLaunchOptions(new CallAdapter(call));
    }

    @PluginMethod
    public void getHostLaunchOptions(final PluginCall call) {
        ensurePageListener();
        glue.getHostLaunchOptions(new CallAdapter(call));
    }

    @PluginMethod
    public void getBuildTokenFingerprint(final PluginCall call) {
        ensurePageListener();
        glue.getBuildTokenFingerprint(getContext() == null ? null : getContext().getApplicationContext(), new CallAdapter(call));
    }

    @PluginMethod
    public void clearAttribute(final PluginCall call) {
        ensurePageListener();
        glue.clearAttribute(new CallAdapter(call));
    }

    @PluginMethod
    public void clearAllAttributes(final PluginCall call) {
        ensurePageListener();
        glue.clearAllAttributes(new CallAdapter(call));
    }

    @PluginMethod
    public void event(final PluginCall call) {
        ensurePageListener();
        glue.event(new CallAdapter(call));
    }

    @PluginMethod
    public void trace(final PluginCall call) {
        ensurePageListener();
        glue.trace(new CallAdapter(call));
    }

    @PluginMethod
    public void logException(final PluginCall call) {
        ensurePageListener();
        glue.logException(new CallAdapter(call));
    }

    @PluginMethod
    public void logUnhandledException(final PluginCall call) {
        ensurePageListener();
        glue.logUnhandledException(new CallAdapter(call));
    }

    @PluginMethod
    public void testNativeCrash(final PluginCall call) {
        ensurePageListener();
        glue.testNativeCrash(new CallAdapter(call));
    }

    @PluginMethod
    public void upload(final PluginCall call) {
        ensurePageListener();
        glue.upload(new CallAdapter(call));
    }

    @PluginMethod
    public void showReportDialog(final PluginCall call) {
        ensurePageListener();
        glue.showReportDialog(new CallAdapter(call));
    }

    @PluginMethod
    public void notify(final PluginCall call) {
        ensurePageListener();
        glue.notify(new CallAdapter(call));
    }

    @PluginMethod
    public void createReport(final PluginCall call) {
        ensurePageListener();
        glue.createReport(new CallAdapter(call));
    }

    @PluginMethod
    public void readReport(final PluginCall call) {
        ensurePageListener();
        glue.readReport(new CallAdapter(call));
    }

    @PluginMethod
    public void updateReport(final PluginCall call) {
        ensurePageListener();
        glue.updateReport(new CallAdapter(call));
    }

    @PluginMethod
    public void addAttachment(final PluginCall call) {
        ensurePageListener();
        glue.addAttachment(new CallAdapter(call));
    }

    @PluginMethod
    public void uploadReport(final PluginCall call) {
        ensurePageListener();
        glue.uploadReport(new CallAdapter(call));
    }

    @PluginMethod
    public void discardReport(final PluginCall call) {
        ensurePageListener();
        glue.discardReport(new CallAdapter(call));
    }

    @PluginMethod
    public void setReportHandler(final PluginCall call) {
        ensurePageListener();
        glue.setReportHandler(new CallAdapter(call));
    }

    @PluginMethod
    public void completeReportHandler(final PluginCall call) {
        ensurePageListener();
        glue.completeReportHandler(new CallAdapter(call));
    }

    @PluginMethod
    public void startTransaction(final PluginCall call) {
        ensurePageListener();
        glue.startTransaction(new CallAdapter(call));
    }

    @PluginMethod
    public void startChildSpan(final PluginCall call) {
        ensurePageListener();
        glue.startChildSpan(new CallAdapter(call));
    }

    @PluginMethod
    public void updateSpan(final PluginCall call) {
        ensurePageListener();
        glue.updateSpan(new CallAdapter(call));
    }

    @PluginMethod
    public void finishSpan(final PluginCall call) {
        ensurePageListener();
        glue.finishSpan(new CallAdapter(call));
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
                // A null value must reach JS as null: JSONObject.put(key, null) would drop the key.
                result.put(entry.getKey(), entry.getValue() == null ? JSONObject.NULL : entry.getValue());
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
