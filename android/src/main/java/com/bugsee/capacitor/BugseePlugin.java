package com.bugsee.capacitor;

import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Rect;
import android.text.TextUtils;
import android.util.Log;

import com.bugsee.library.Bugsee;
import com.bugsee.library.capture.BugseeCaptureCoordinator;
import com.bugsee.library.contracts.exchange.BugseeExchangeFactory;
import com.bugsee.library.contracts.exchange.NetworkEvent;
import com.bugsee.library.contracts.exchange.NetworkEvent.NetworkBodyAbsenceReason;
import com.bugsee.library.contracts.exchange.NetworkEvent.NetworkEventStage;
import com.bugsee.library.contracts.exchange.NetworkEvent.WebSocketEventType;
import com.bugsee.library.contracts.extensions.Feedback;
import com.bugsee.library.contracts.internal.BugseeWrapper;
import com.bugsee.library.contracts.options.IssueSeverity;
import com.bugsee.library.contracts.options.LogLevel;
import com.bugsee.library.contracts.options.Options;
import com.bugsee.library.contracts.options.VideoMode;
import com.bugsee.library.contracts.options.VideoQuality;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.Serializable;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

@CapacitorPlugin(name = "Bugsee")
public class BugseePlugin extends Plugin {

    private static final String TAG = "BugseeCapacitor";

    /**
     * {@link BugseeWrapper} we hand to the SDK before the first call to
     * {@link Bugsee#launch}. The 7.x SDK uses this contract (replacing
     * the 6.x {@code wrapper_info} map) to identify the wrapping layer
     * and to call back into us when it needs platform-specific data —
     * notably the {@code "vh"} request that asks for the WebView's
     * DOM-based view hierarchy.
     *
     * <p>The wrapper holds a reference to this plugin instance so it
     * can resolve the live {@code WebView} on each {@code requestData}
     * call.
     */
    private BugseeWrapper wrapper;
    private volatile boolean wrapperRegistered = false;

    private void ensureWrapperRegistered() {
        if (wrapperRegistered) return;
        synchronized (this) {
            if (wrapperRegistered) return;
            if (wrapper == null) {
                wrapper = new BugseeCapacitorWrapper(this);
            }
            BugseeCaptureCoordinator.getInstance().setWrapper(wrapper);
            wrapperRegistered = true;
        }
    }

    /**
     * Marker exception used by the JS exception handler to forward
     * stringified JS exceptions through the Bugsee SDK. The simple
     * class name {@code CordovaWebException} is preserved verbatim
     * from the Cordova plugin so the Bugsee backend's deduplication
     * and JS-frame symbolication paths continue to recognise it
     * across both wrappers.
     */
    private static class CordovaWebException extends Throwable {
        public CordovaWebException(String message) {
            super(message);
        }
    }

    /** Recursive JSONObject → HashMap, dropping JSON nulls. */
    private static HashMap<String, Object> toMap(JSONObject object) {
        HashMap<String, Object> map = new HashMap<>();
        if (object == null) return map;

        Iterator<String> keys = object.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            try {
                Object v = object.get(key);
                if (v == JSONObject.NULL) {
                    continue;
                }
                if (v instanceof JSONObject) {
                    map.put(key, toMap((JSONObject) v));
                } else {
                    map.put(key, v);
                }
            } catch (JSONException e) {
                // ignore individual key failure
            }
        }
        return map;
    }

    /**
     * Translates the legacy 6.x option keys our cross-platform JS layer
     * still emits (so the iOS bridge — pinned at Bugsee 6.x until iOS
     * 7.x ships — keeps working unchanged) into the 7.x {@code Options.*}
     * keys the Android SDK now requires. Keys removed in 7.x are dropped
     * silently. Enum-typed values arrive as ints from JS and are mapped
     * to their concrete enum constants.
     */
    private static HashMap<String, Serializable> rekeyAndConvert(HashMap<String, Object> in) {
        HashMap<String, Serializable> out = new HashMap<>();
        if (in == null) return out;

        for (Map.Entry<String, Object> e : in.entrySet()) {
            String key = e.getKey();
            Object val = e.getValue();
            if (val == null) continue;

            String newKey;

            switch (key) {
                // unchanged keys
                case "CaptureLogs":         newKey = Options.CaptureLogs;       break;
                case "WifiOnlyUpload":      newKey = Options.WifiOnlyUpload;    break;

                // straight renames
                case "ShakeToReport":       newKey = Options.ReportingTriggerByShake;          break;
                case "CrashReport":         newKey = Options.DetectAndReportCrash;             break;
                case "MaxRecordingTime":    newKey = Options.Duration;                         break;
                case "VideoEnabled":        newKey = Options.CaptureVideo;                     break;
                case "ScreenshotEnabled":   newKey = Options.CaptureScreenshot;                break;
                case "MonitorNetwork":
                case "monitorNetwork":      newKey = Options.CaptureNetwork;                   break;
                case "FrameRate":           newKey = Options.CaptureVideoFrameRate;            break;
                case "BugseeReportPrioritySelector":
                                            newKey = Options.ReportingUIPrioritySelectorEnabled; break;
                case "BugseeDefaultBugPriority":
                                            newKey = Options.ReportingDefaultBugPriority;      break;
                case "BugseeDefaultCrashPriority":
                                            newKey = Options.ReportingDefaultCrashPriority;    break;
                case "ReportSummaryRequired":
                                            newKey = Options.ReportingUISummaryRequired;       break;
                case "ReportDescriptionRequired":
                                            newKey = Options.ReportingUIDescriptionRequired;   break;
                case "ReportEmailRequired": newKey = Options.ReportingUIEmailRequired;         break;
                case "NotificationBarTrigger":
                                            newKey = Options.ReportingTriggerByNotification;   break;
                case "HandleAnr":           newKey = Options.DetectAndReportHang;              break;
                case "bodySizeLimit":       newKey = Options.CaptureNetworkBodySizeLimit;      break;

                // enum-typed renames
                case "VideoMode":           newKey = Options.CaptureVideoMode;                 break;
                case "VideoQuality":        newKey = Options.CaptureVideoQuality;              break;

                // removed in 7.x → drop silently
                case "MaxDataSize":
                case "MinFrameRate":
                case "MaxFrameRate":
                case "CaptureDeviceAndNetworkNames":
                case "ServiceMode":
                case "FallbackVideoMode":
                    continue;

                // unknown / custom passthrough
                default:
                    newKey = key;
                    break;
            }

            Serializable newVal;
            if (Options.CaptureVideoMode.equals(newKey)) {
                newVal = mapVideoMode(val);
            } else if (Options.CaptureVideoQuality.equals(newKey)) {
                newVal = mapVideoQuality(val);
            } else if (Options.ReportingDefaultBugPriority.equals(newKey)
                    || Options.ReportingDefaultCrashPriority.equals(newKey)
                    || Options.ReportingDefaultErrorPriority.equals(newKey)) {
                newVal = mapSeverity(val);
            } else if (val instanceof Serializable) {
                newVal = (Serializable) val;
            } else {
                continue; // can't ship through Bugsee.launch — skip
            }

            if (newVal != null) {
                out.put(newKey, newVal);
            }
        }

        return out;
    }

    private static IssueSeverity mapSeverity(Object raw) {
        try {
            int level = ((Number) raw).intValue();
            return severityFromInt(level, null);
        } catch (Throwable ignore) { return null; }
    }

    /**
     * Maps the legacy V1/V2/V3 numeric VideoMode values still emitted by
     * the JS layer onto 7.x's {@code None / Fullscreen / DirectBuffers}.
     * Pre-existing 6.x users (V1 = legacy fullscreen; V2/V3 =
     * MediaProjection-based) get the closest 7.x equivalents.
     */
    private static VideoMode mapVideoMode(Object raw) {
        try {
            int idx = ((Number) raw).intValue();
            switch (idx) {
                case 0:  return VideoMode.None;
                case 1:  return VideoMode.Fullscreen;       // legacy V1
                case 2:                                     // legacy V2
                case 3:  return VideoMode.DirectBuffers;    // legacy V3
                case 20: return VideoMode.Fullscreen;       // explicit 7.x int
                case 21: return VideoMode.DirectBuffers;    // explicit 7.x int
                default: return null;
            }
        } catch (Throwable ignore) { return null; }
    }

    private static VideoQuality mapVideoQuality(Object raw) {
        try {
            int idx = ((Number) raw).intValue();
            VideoQuality[] all = VideoQuality.values();
            if (idx >= 0 && idx < all.length) return all[idx];
        } catch (Throwable ignore) {}
        return null;
    }

    private static IssueSeverity severityFromInt(int level, IssueSeverity fallback) {
        switch (level) {
            case 1: return IssueSeverity.VeryLow;
            case 2: return IssueSeverity.Medium;
            case 3: return IssueSeverity.High;
            case 4: return IssueSeverity.Critical;
            case 5: return IssueSeverity.Blocker;
            default: return fallback;
        }
    }

    // ------------------------------------------------------------------
    // Lifecycle
    // ------------------------------------------------------------------

    @PluginMethod
    public void launch(PluginCall call) {
        String appToken = call.getString("token", "");
        if (TextUtils.isEmpty(appToken)) {
            call.reject("Application token is missing!");
            return;
        }

        // The BugseeWrapper must be in place before the SDK starts
        // capturing, so the underlying capture providers see the
        // wrapper type/version from their first init.
        ensureWrapperRegistered();

        HashMap<String, Serializable> options = rekeyAndConvert(toMap(call.getObject("options")));

        Bugsee.launch(getActivity(), appToken, options);
        call.resolve();
    }

    @PluginMethod
    public void relaunch(PluginCall call) {
        ensureWrapperRegistered();

        HashMap<String, Serializable> options = rekeyAndConvert(toMap(call.getObject("options")));

        Bugsee.relaunch(options);
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Bugsee.stop();
        call.resolve();
    }

    @PluginMethod
    public void pause(PluginCall call) {
        Bugsee.startBlackout();
        call.resolve();
    }

    @PluginMethod
    public void resume(PluginCall call) {
        Bugsee.endBlackout();
        call.resolve();
    }

    // ------------------------------------------------------------------
    // Reporting
    // ------------------------------------------------------------------

    @PluginMethod
    public void upload(PluginCall call) {
        String summary = call.getString("summary", "");
        String description = call.getString("description", "");
        int level = call.getInt("severity", 2);
        IssueSeverity severity = severityFromInt(level, IssueSeverity.Medium);
        Bugsee.upload(summary, description, severity);
        call.resolve();
    }

    @PluginMethod
    public void showReportDialog(PluginCall call) {
        String summary = call.getString("summary", "");
        String description = call.getString("description", "");
        Integer level = call.getInt("severity");
        if (level != null) {
            IssueSeverity severity = severityFromInt(level.intValue(), null);
            Bugsee.showReportDialog(summary, description, severity);
        } else {
            Bugsee.showReportDialog(summary, description);
        }
        call.resolve();
    }

    @PluginMethod
    public void showFeedbackUI(PluginCall call) {
        Feedback feedback = Bugsee.ext(Feedback.class);
        if (feedback != null) {
            feedback.showFeedbackActivity();
        } else {
            Log.w(TAG, "Feedback extension absent — add com.bugsee:bugsee-android-feedback to enable showFeedbackUI()");
        }
        call.resolve();
    }

    @PluginMethod
    public void setDefaultFeedbackGreeting(PluginCall call) {
        String message = call.getString("message");
        if (TextUtils.isEmpty(message)) {
            call.reject("Message is missing!");
            return;
        }
        Feedback feedback = Bugsee.ext(Feedback.class);
        if (feedback != null) {
            feedback.setDefaultFeedbackGreeting(message);
        } else {
            Log.w(TAG, "Feedback extension absent — add com.bugsee:bugsee-android-feedback to enable setDefaultFeedbackGreeting()");
        }
        call.resolve();
    }

    // ------------------------------------------------------------------
    // Events / traces / logs
    // ------------------------------------------------------------------

    @PluginMethod
    public void event(PluginCall call) {
        String name = call.getString("name");
        if (TextUtils.isEmpty(name)) {
            call.reject("Event name is missing!");
            return;
        }
        JSObject jo = call.getObject("params");
        if (jo != null) {
            Bugsee.event(name, toMap(jo));
        } else {
            Bugsee.event(name);
        }
        call.resolve();
    }

    @PluginMethod
    public void trace(PluginCall call) {
        String name = call.getString("name");
        if (TextUtils.isEmpty(name)) {
            call.reject("Trace name is missing!");
            return;
        }
        Object value = call.getData().opt("value");
        if (value == null || value == JSONObject.NULL) {
            call.reject("Value is missing!");
            return;
        }
        if (value instanceof JSONObject) {
            Bugsee.trace(name, toMap((JSONObject) value));
        } else {
            Bugsee.trace(name, value);
        }
        call.resolve();
    }

    @PluginMethod
    public void log(PluginCall call) {
        String message = call.getString("message");
        if (TextUtils.isEmpty(message)) {
            call.reject("Message is missing!");
            return;
        }
        int level = call.getInt("level", 0);
        LogLevel logLevel;
        switch (level) {
            case 5: logLevel = LogLevel.Verbose; break;
            case 4: logLevel = LogLevel.Debug;   break;
            case 3: logLevel = LogLevel.Info;    break;
            case 2: logLevel = LogLevel.Warning; break;
            case 1: logLevel = LogLevel.Error;   break;
            default: logLevel = LogLevel.Info;   break;
        }
        Bugsee.log(message, logLevel);
        call.resolve();
    }

    @PluginMethod
    public void logNetworkEvent(PluginCall call) {
        String networkJson = call.getString("event");
        if (TextUtils.isEmpty(networkJson)) {
            call.resolve();
            return;
        }

        JSONObject parsed;
        try {
            parsed = new JSONObject(networkJson);
        } catch (JSONException e) {
            call.resolve();
            return;
        }

        // SDK 7.0.0-beta8+: NetworkEvent instances must come from the
        // pooled BugseeExchangeFactory rather than be hand-rolled by the
        // wrapper. The factory may return null before launch / after stop;
        // in that window we silently drop the event (matching the SDK's
        // own behaviour).
        BugseeExchangeFactory factory = Bugsee.getExchangeFactory();

        long ts = parsed.optLong("timestamp", 0L);
        if (ts <= 0L) ts = System.currentTimeMillis();

        String netType = parsed.optString("net_type", "web");
        String typeStr = parsed.optString("type", "");
        boolean isWebSocket = "websocket".equalsIgnoreCase(netType);

        NetworkEventStage stage = isWebSocket
                ? NetworkEventStage.WebSocket
                : parseStage(typeStr);

        String id = nullIfEmpty(parsed.optString("id", ""));
        String httpMethod = nullIfEmpty(parsed.optString("method", ""));

        NetworkEvent ev = factory.createNetworkEvent(ts, stage, id, "capacitor", httpMethod);
        if (ev == null) {
            // SDK not ready — drop quietly.
            call.resolve();
            return;
        }

        ev.setUrl(nullIfEmpty(parsed.optString("url", "")));
        ev.setBody(parsed.isNull("body") ? null : parsed.optString("body", ""));
        ev.setSize(parsed.optLong("size", 0L));
        ev.setResponseCode(parsed.optInt("status", 0));
        ev.setBodyAbsenceReason(parseAbsenceReason(parsed.optString("no_body_reason", null)));

        Object errObj = parsed.opt("error");
        if (errObj instanceof String) {
            ev.setErrorShortMessage((String) errObj);
        } else if (errObj instanceof JSONObject) {
            JSONObject errJson = (JSONObject) errObj;
            ev.setErrorShortMessage(errJson.optString("error", null));
            String desc = errJson.optString("description", null);
            if (desc != null && !desc.isEmpty()) {
                ev.setErrorDescription(desc);
            }
        }

        JSONObject hdrObj = parsed.optJSONObject("headers");
        if (hdrObj != null) {
            HashMap<String, String> hdr = new HashMap<>();
            Iterator<String> it = hdrObj.keys();
            while (it.hasNext()) {
                String k = it.next();
                hdr.put(k, hdrObj.optString(k, ""));
            }
            ev.setHeaders(hdr);
        }

        // requiresFiltering = true so any setNetworkFilter callbacks
        // configured on the SDK still apply to JS-bridged events,
        // matching how natively-captured events flow.
        Bugsee.addNetworkEvent(ev, true);
        call.resolve();
    }

    private static String nullIfEmpty(String s) {
        return (s == null || s.isEmpty() || "null".equals(s)) ? null : s;
    }

    private static NetworkEventStage parseStage(String s) {
        if (s == null) return NetworkEventStage.RequestCompleted;
        switch (s) {
            case "before":   return NetworkEventStage.RequestStarted;
            case "complete": return NetworkEventStage.RequestCompleted;
            case "redirect": return NetworkEventStage.Redirect;
            case "error":    return NetworkEventStage.RequestErrored;
            case "cancel":   // legacy JS value
            case "abort":    return NetworkEventStage.RequestAborted;
            case "timing":   return NetworkEventStage.RequestTimingsReceived;
            default:         return NetworkEventStage.RequestCompleted;
        }
    }

    @SuppressWarnings("unused")
    private static WebSocketEventType parseWsType(String s) {
        if (s == null) return null;
        switch (s) {
            case "create":  return WebSocketEventType.Create;
            case "open":    return WebSocketEventType.Open;
            case "send":    return WebSocketEventType.Send;
            case "message": return WebSocketEventType.Message;
            case "close":   return WebSocketEventType.Close;
            case "error":   return WebSocketEventType.Error;
            default:        return null;
        }
    }

    private static NetworkBodyAbsenceReason parseAbsenceReason(String s) {
        if (s == null || s.isEmpty() || "null".equals(s)) return null;
        switch (s) {
            case "no_data":                  return NetworkBodyAbsenceReason.NoData;
            case "size_too_large":           return NetworkBodyAbsenceReason.SizeTooLarge;
            case "unsupported_content_type": return NetworkBodyAbsenceReason.UnsupportedContentType;
            case "no_content_type":          return NetworkBodyAbsenceReason.NoContentType;
            case "cant_read_data":           return NetworkBodyAbsenceReason.CantReadData;
            case "unsupported_charset":      return NetworkBodyAbsenceReason.UnsupportedCharset;
            case "encoded_content":          return NetworkBodyAbsenceReason.EncodedContent;
            default:                         return NetworkBodyAbsenceReason.None;
        }
    }

    @PluginMethod
    public void logException(PluginCall call) {
        String exceptionJson = call.getString("exception", "");
        boolean isHandled = call.getBoolean("isHandled", false);

        CordovaWebException ex = new CordovaWebException(exceptionJson);
        if (isHandled) {
            Bugsee.logException(ex);
        } else {
            Bugsee.onUncaughtException(Thread.currentThread(), ex);
        }
        call.resolve();
    }

    // ------------------------------------------------------------------
    // Attributes (signature tightened in 7.x: setAttribute now takes Serializable)
    // ------------------------------------------------------------------

    @PluginMethod
    public void setAttribute(PluginCall call) {
        String name = call.getString("name");
        if (TextUtils.isEmpty(name)) {
            call.reject("Attribute name is missing!");
            return;
        }

        Object raw = call.getData().opt("value");
        if (raw == null || raw == JSONObject.NULL) {
            // Match legacy "set null = clear" behaviour.
            Bugsee.clearAttribute(name);
            call.resolve();
            return;
        }

        Serializable value;
        if (raw instanceof JSONObject) {
            value = toMap((JSONObject) raw);
        } else if (raw instanceof Serializable) {
            value = (Serializable) raw;
        } else {
            value = raw.toString();
        }
        Bugsee.setAttribute(name, value);
        call.resolve();
    }

    @PluginMethod
    public void getAttribute(PluginCall call) {
        String name = call.getString("name");
        if (TextUtils.isEmpty(name)) {
            call.reject("Attribute name is missing!");
            return;
        }
        Object value = Bugsee.getAttribute(name);
        JSObject ret = new JSObject();
        if (value != null) {
            ret.put("value", value.toString());
        } else {
            ret.put("value", JSONObject.NULL);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void clearAttribute(PluginCall call) {
        String name = call.getString("name");
        if (TextUtils.isEmpty(name)) {
            call.reject("Attribute name is missing!");
            return;
        }
        Bugsee.clearAttribute(name);
        call.resolve();
    }

    @PluginMethod
    public void clearAllAttributes(PluginCall call) {
        Bugsee.clearAllAttributes();
        call.resolve();
    }

    // ------------------------------------------------------------------
    // Email — mapped onto the new generic UserIdentifier API in 7.x.
    // The 7.x SDK no longer has a dedicated email field; UserIdentifier
    // is "any string identifying the current user" per the SDK javadoc.
    // The JS API surface ({set,get,clear}Email) is preserved unchanged
    // so callers migrating from the Cordova wrapper don't have to touch
    // their code.
    // ------------------------------------------------------------------

    @PluginMethod
    public void setEmail(PluginCall call) {
        String email = call.getString("email");
        if (TextUtils.isEmpty(email)) {
            call.reject("Email is missing!");
            return;
        }
        Bugsee.setUserIdentifier(email);
        call.resolve();
    }

    @PluginMethod
    public void getEmail(PluginCall call) {
        String value = Bugsee.getUserIdentifier();
        JSObject ret = new JSObject();
        if (value != null) {
            ret.put("email", value);
        } else {
            ret.put("email", JSONObject.NULL);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void clearEmail(PluginCall call) {
        Bugsee.clearUserIdentifier();
        call.resolve();
    }

    // ------------------------------------------------------------------
    // Secure rectangles (unchanged across 6.x and 7.x)
    // ------------------------------------------------------------------

    @PluginMethod
    public void addSecureRect(PluginCall call) {
        int left = call.getInt("x", 0);
        int top = call.getInt("y", 0);
        int width = call.getInt("width", 0);
        int height = call.getInt("height", 0);
        // Android operates with { left, top, right, bottom }
        Bugsee.addSecureRectangle(new Rect(left, top, left + width, top + height));
        call.resolve();
    }

    @PluginMethod
    public void removeSecureRect(PluginCall call) {
        int left = call.getInt("x", 0);
        int top = call.getInt("y", 0);
        int width = call.getInt("width", 0);
        int height = call.getInt("height", 0);
        Bugsee.removeSecureRectangle(new Rect(left, top, left + width, top + height));
        call.resolve();
    }

    @PluginMethod
    public void getAllSecureRects(PluginCall call) {
        List<Rect> rects = Bugsee.getAllSecureRectangles();
        JSArray arr = new JSArray();
        for (Rect r : rects) {
            JSArray pts = new JSArray();
            pts.put(r.left);
            pts.put(r.top);
            pts.put(r.right - r.left);
            pts.put(r.bottom - r.top);
            arr.put(pts);
        }
        JSObject ret = new JSObject();
        ret.put("rects", arr);
        call.resolve(ret);
    }

    @PluginMethod
    public void removeAllSecureRects(PluginCall call) {
        Bugsee.removeAllSecureRectangles();
        call.resolve();
    }

    // ------------------------------------------------------------------
    // Misc
    // ------------------------------------------------------------------

    @PluginMethod
    public void hideKeyboard(PluginCall call) {
        // No equivalent on Android in the underlying Bugsee SDK;
        // resolve quietly so the JS API stays uniform across platforms.
        call.resolve();
    }

    @PluginMethod
    public void captureViewHierarchy(PluginCall call) {
        Bugsee.captureViewHierarchy();
        call.resolve();
    }

    @PluginMethod
    public void getVersions(PluginCall call) {
        try {
            PackageManager pm = getActivity().getPackageManager();
            String pkg = getActivity().getPackageName();
            PackageInfo info = pm.getPackageInfo(pkg, 0);
            JSObject ret = new JSObject();
            ret.put("version", info.versionName);
            ret.put("build", Integer.toString(info.versionCode));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to get application version and build");
        }
    }
}
