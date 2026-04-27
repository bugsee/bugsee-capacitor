package com.bugsee.capacitor;

import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Rect;
import android.text.TextUtils;

import com.bugsee.library.Bugsee;
import com.bugsee.library.BugseeInternalAdapter;
import com.bugsee.library.data.IssueSeverity;
import com.bugsee.library.data.VideoMode;
import com.bugsee.library.data.VideoQuality;
import com.bugsee.library.events.BugseeLogLevel;
import com.bugsee.library.exchange.ExchangeNetworkEvent;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;

@CapacitorPlugin(name = "Bugsee")
public class BugseePlugin extends Plugin {

    /**
     * Marker exception used by the JS exception handler to forward
     * stringified JS exceptions through the Bugsee SDK. The simple
     * class name "CordovaWebException" is kept verbatim from the
     * Cordova plugin so Bugsee backend deduplication and JS-frame
     * symbolication remain compatible across the two wrappers.
     */
    private static class CordovaWebException extends Throwable {
        public CordovaWebException(String message) {
            super(message);
        }
    }

    private static HashMap<String, Object> toMap(JSONObject object) {
        HashMap<String, Object> map = new HashMap<>();

        if (object == null) {
            return map;
        }

        Iterator<String> keys = object.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            try {
                map.put(key, object.get(key));
            } catch (JSONException e) {
                // ignore
            }
        }

        return map;
    }

    private void preprocessOptions(HashMap<String, Object> launchOptions) {
        if (launchOptions == null) {
            return;
        }

        if (launchOptions.containsKey("VideoQuality")) {
            try {
                Object rawVQ = launchOptions.get("VideoQuality");
                if (rawVQ != null) {
                    int index = ((Number) rawVQ).intValue();
                    VideoQuality vq = VideoQuality.values()[index];
                    launchOptions.put("VideoQuality", vq);
                }
            } catch (Throwable ignore) {}
        }

        if (launchOptions.containsKey("VideoMode")) {
            try {
                Object rawVM = launchOptions.get("VideoMode");
                if (rawVM != null) {
                    int index = ((Number) rawVM).intValue();
                    VideoMode vm = VideoMode.values()[index];
                    launchOptions.put("VideoMode", vm);
                }
            } catch (Throwable ignore) {}
        }

        if (launchOptions.containsKey("FallbackVideoMode")) {
            try {
                Object rawVM = launchOptions.get("FallbackVideoMode");
                if (rawVM != null) {
                    int index = ((Number) rawVM).intValue();
                    VideoMode vm = VideoMode.values()[index];
                    launchOptions.put("FallbackVideoMode", vm);
                }
            } catch (Throwable ignore) {}
        }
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

    // -----------------------------------------------------------------
    // Lifecycle
    // -----------------------------------------------------------------

    @PluginMethod
    public void launch(PluginCall call) {
        String appToken = call.getString("token", "");

        if (TextUtils.isEmpty(appToken)) {
            call.reject("Application token is missing!");
            return;
        }

        HashMap<String, Object> options = toMap(call.getObject("options"));
        preprocessOptions(options);

        HashMap<String, Object> wrapperInfo = new HashMap<>();
        wrapperInfo.put("type", "capacitor");
        wrapperInfo.put("version", BugseePluginVersion.VERSION);
        wrapperInfo.put("build", BugseePluginVersion.BUILD);
        options.put("wrapper_info", wrapperInfo);

        BugseeInternalAdapter.launch(getActivity(), appToken, options);

        call.resolve();
    }

    @PluginMethod
    public void relaunch(PluginCall call) {
        HashMap<String, Object> options = toMap(call.getObject("options"));
        preprocessOptions(options);

        HashMap<String, Object> wrapperInfo = new HashMap<>();
        wrapperInfo.put("type", "capacitor");
        wrapperInfo.put("version", BugseePluginVersion.VERSION);
        wrapperInfo.put("build", BugseePluginVersion.BUILD);
        options.put("wrapper_info", wrapperInfo);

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
        Bugsee.pause();
        call.resolve();
    }

    @PluginMethod
    public void resume(PluginCall call) {
        Bugsee.resume();
        call.resolve();
    }

    // -----------------------------------------------------------------
    // Reporting
    // -----------------------------------------------------------------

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

        IssueSeverity severity = (level != null)
                ? severityFromInt(level.intValue(), null)
                : null;

        Bugsee.showReportDialog(summary, description, severity);

        call.resolve();
    }

    @PluginMethod
    public void showFeedbackUI(PluginCall call) {
        Bugsee.showFeedbackActivity(getActivity());
        call.resolve();
    }

    @PluginMethod
    public void setDefaultFeedbackGreeting(PluginCall call) {
        String message = call.getString("message");

        if (TextUtils.isEmpty(message)) {
            call.reject("Message is missing!");
            return;
        }

        Bugsee.setDefaultFeedbackGreeting(message);
        call.resolve();
    }

    // -----------------------------------------------------------------
    // Events / traces / logs
    // -----------------------------------------------------------------

    @PluginMethod
    public void event(PluginCall call) {
        String name = call.getString("name");

        if (TextUtils.isEmpty(name)) {
            call.reject("Event name is missing!");
            return;
        }

        JSObject jsonObject = call.getObject("params");

        if (jsonObject != null) {
            Bugsee.event(name, toMap(jsonObject));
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

        BugseeLogLevel bugseeLogLevel;
        switch (level) {
            case 5: bugseeLogLevel = BugseeLogLevel.Verbose; break;
            case 4: bugseeLogLevel = BugseeLogLevel.Debug;   break;
            case 3: bugseeLogLevel = BugseeLogLevel.Info;    break;
            case 2: bugseeLogLevel = BugseeLogLevel.Warning; break;
            case 1: bugseeLogLevel = BugseeLogLevel.Error;   break;
            default: bugseeLogLevel = BugseeLogLevel.Info;   break;
        }

        Bugsee.log(message, bugseeLogLevel);
        call.resolve();
    }

    @PluginMethod
    public void logNetworkEvent(PluginCall call) {
        String networkJson = call.getString("event");

        if (TextUtils.isEmpty(networkJson)) {
            call.resolve();
            return;
        }

        JSONObject parsedEvent;
        try {
            parsedEvent = new JSONObject(networkJson);
        } catch (JSONException e) {
            call.resolve();
            return;
        }

        ExchangeNetworkEvent netEvent = new ExchangeNetworkEvent();

        String netEventType = parsedEvent.optString("net_type", "web");
        String eventType;

        if ("websocket".equals(netEventType)) {
            eventType = "websocket";
            netEvent.webSocketEventType = parsedEvent.optString("type", "");
        } else {
            eventType = parsedEvent.optString("type", "");
        }

        netEvent.timestamp = System.currentTimeMillis();
        netEvent.id = parsedEvent.optString("id", "");
        netEvent.type = eventType;
        netEvent.method = parsedEvent.optString("method", "");
        netEvent.url = parsedEvent.optString("url", "");
        netEvent.size = parsedEvent.optLong("size", 0);
        netEvent.status = parsedEvent.optInt("status", 0);
        netEvent.isSupplement = parsedEvent.optBoolean("isSupplement", false);

        netEvent.body = parsedEvent.isNull("body")
                ? null
                : parsedEvent.optString("body", "");
        netEvent.no_body_reason = parsedEvent.isNull("no_body_reason")
                ? null
                : parsedEvent.optString("no_body_reason", "");
        netEvent.error = parsedEvent.isNull("error")
                ? null
                : parsedEvent.optString("error", "");

        HashMap<String, String> headers = new HashMap<>();
        JSONObject headersObj = parsedEvent.optJSONObject("headers");
        if (headersObj != null) {
            Iterator<String> keys = headersObj.keys();
            while (keys.hasNext()) {
                String hKey = keys.next();
                headers.put(hKey, headersObj.optString(hKey, ""));
            }
        }
        netEvent.headers = headers;

        BugseeInternalAdapter.addNetworkEvent(netEvent);

        call.resolve();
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

    // -----------------------------------------------------------------
    // Attributes
    // -----------------------------------------------------------------

    @PluginMethod
    public void setAttribute(PluginCall call) {
        String name = call.getString("name");

        if (TextUtils.isEmpty(name)) {
            call.reject("Attribute name is missing!");
            return;
        }

        // Mirror the legacy semantics: forward primitives as-is; if a JSON
        // object slipped through (caller bypasses the Bugsee TS class),
        // convert it to a HashMap so the SDK can ingest it.
        Object rawValue = call.getData().opt("value");

        if (rawValue instanceof JSONObject) {
            Bugsee.setAttribute(name, toMap((JSONObject) rawValue));
        } else if (rawValue == null || rawValue == JSONObject.NULL) {
            Bugsee.setAttribute(name, null);
        } else {
            Bugsee.setAttribute(name, rawValue);
        }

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

    // -----------------------------------------------------------------
    // Email
    // -----------------------------------------------------------------

    @PluginMethod
    public void setEmail(PluginCall call) {
        String email = call.getString("email");

        if (TextUtils.isEmpty(email)) {
            call.reject("Email is missing!");
            return;
        }

        Bugsee.setEmail(email);
        call.resolve();
    }

    @PluginMethod
    public void getEmail(PluginCall call) {
        String email = Bugsee.getEmail();

        JSObject ret = new JSObject();
        if (email != null) {
            ret.put("email", email);
        } else {
            ret.put("email", JSONObject.NULL);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void clearEmail(PluginCall call) {
        Bugsee.setEmail(null);
        call.resolve();
    }

    // -----------------------------------------------------------------
    // Secure rectangles
    // -----------------------------------------------------------------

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

        // Android operates with { left, top, right, bottom }
        Bugsee.removeSecureRectangle(new Rect(left, top, left + width, top + height));

        call.resolve();
    }

    @PluginMethod
    public void getAllSecureRects(PluginCall call) {
        ArrayList<Rect> secureRects = Bugsee.getAllSecureRectangles();
        JSArray rectsArray = new JSArray();

        for (Rect rect : secureRects) {
            JSArray points = new JSArray();
            points.put(rect.left);
            points.put(rect.top);
            points.put(rect.right - rect.left);
            points.put(rect.bottom - rect.top);
            rectsArray.put(points);
        }

        JSObject ret = new JSObject();
        ret.put("rects", rectsArray);
        call.resolve(ret);
    }

    @PluginMethod
    public void removeAllSecureRects(PluginCall call) {
        Bugsee.removeAllSecureRectangles();
        call.resolve();
    }

    // -----------------------------------------------------------------
    // Misc
    // -----------------------------------------------------------------

    @PluginMethod
    public void hideKeyboard(PluginCall call) {
        // No equivalent on Android in the underlying Bugsee SDK; the
        // Cordova plugin had this stubbed too. Resolve quietly so the
        // JS API stays uniform across platforms.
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
            PackageManager packageManager = getActivity().getPackageManager();
            String packageName = getActivity().getPackageName();
            PackageInfo info = packageManager.getPackageInfo(packageName, 0);

            JSObject ret = new JSObject();
            ret.put("version", info.versionName);
            ret.put("build", Integer.toString(info.versionCode));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to get application version and build");
        }
    }
}
