package com.bugsee.cordova;

import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.text.TextUtils;
import android.graphics.Rect;
import com.bugsee.library.Bugsee;
import com.bugsee.library.BugseeInternalAdapter;
import com.bugsee.library.exchange.ExchangeNetworkEvent;
import com.bugsee.library.data.IssueSeverity;
import com.bugsee.library.data.VideoMode;
import com.bugsee.library.data.VideoQuality;
import com.bugsee.library.events.BugseeLogLevel;
import com.bugsee.library.ExceptionLoggingOptions;

import org.apache.cordova.CordovaPlugin;
import org.apache.cordova.CallbackContext;
import org.apache.cordova.PluginResult;
import org.apache.cordova.LOG;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.Iterator;
import java.util.ArrayList;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;


public class BugseePlugin extends CordovaPlugin {
    private static class CordovaWebException extends Throwable {
        public CordovaWebException(String message) {
            super(message);
        }
    }

    private static String LOG_TAG = "Bugsee Plugin";

    private void error(CallbackContext ctx, String message) {
        LOG.e(LOG_TAG, message);
        ctx.error(message);
    }

    private static HashMap<String, Object> toMap(JSONObject object) {
        HashMap<String, Object> map = new HashMap();

        if (object == null) {
            return map;
        }

        Iterator keys = object.keys();

        while (keys.hasNext()) {
            String key = (String) keys.next();
            try {
                map.put(key, object.get(key));
            } catch (JSONException e) {
            }
        }

        return map;
    }

    @Override
    public boolean execute(String action, JSONArray args, final CallbackContext ctx) {
        switch (action) {
            case "launch":
                return launch(args, ctx);
            case "relaunch":
                return relaunch(args, ctx);
            case "stop":
                return stop(ctx);
            case "upload":
                return upload(args, ctx);
            case "showReportDialog":
                return showReportDialog(args, ctx);
            case "event":
                return event(args, ctx);
            case "trace":
                return trace(args, ctx);
            case "pause":
                return pause(args, ctx);
            case "resume":
                return resume(args, ctx);
            case "log":
                return log(args, ctx);
            case "logNetworkEvent":
                return logNetworkEvent(args, ctx);
            case "showFeedbackUI":
                return showFeedbackUI(args, ctx);
            case "setDefaultFeedbackGreeting":
                return setDefaultFeedbackGreeting(args, ctx);
            case "setAttribute":
                return setAttribute(args, ctx);
            case "getAttribute":
                return getAttribute(args, ctx);
            case "clearAttribute":
                return clearAttribute(args, ctx);
            case "clearAllAttributes":
                return clearAllAttributes(args, ctx);
            case "setEmail":
                return setEmail(args, ctx);
            case "clearEmail":
                return clearEmail(ctx);
            case "getEmail":
                return getEmail(args, ctx);
            case "logException":
                return logException(args, ctx);
            case "getVersions":
                return getVersions(ctx);
            case "addSecureRect":
                return addSecureRect(args, ctx);
            case "removeSecureRect":
                return removeSecureRect(args, ctx);
            case "getAllSecureRects":
                return getAllSecureRects(ctx);
            case "removeAllSecureRects":
                return removeAllSecureRects(ctx);
            case "hideKeyboard":
                return hideKeyboard(args, ctx);
            case "captureViewHierarchy":
                return captureViewHierarchy(ctx);
        }

        return true;
    }

    private void preprocessOptions(HashMap<String, Object> launchOptions) {
        if (launchOptions == null) {
            return;
        }

        if (launchOptions.containsKey("VideoQuality")) {
            try {
                Object rawVQ = launchOptions.get("VideoQuality");
                if (rawVQ != null) {
                    int index = (int) rawVQ;
                    VideoQuality vq = VideoQuality.values()[index];
                    launchOptions.put("VideoQuality", vq);
                }
            } catch (Throwable ignore) {}
        }

        if (launchOptions.containsKey("VideoMode")) {
            try {
                Object rawVM = launchOptions.get("VideoMode");
                if (rawVM != null) {
                    int index = (int) rawVM;
                    VideoMode vq = VideoMode.values()[index];
                    launchOptions.put("VideoMode", vq);
                }
            } catch (Throwable ignore) {}
        }

        if (launchOptions.containsKey("FallbackVideoMode")) {
            try {
                Object rawVM = launchOptions.get("FallbackVideoMode");
                if (rawVM != null) {
                    int index = (int) rawVM;
                    VideoMode vq = VideoMode.values()[index];
                    launchOptions.put("FallbackVideoMode", vq);
                }
            } catch (Throwable ignore) {}
        }
    }

    private boolean launch(JSONArray args, final CallbackContext ctx) {
        String appToken = args.optString(0, "");

        if (TextUtils.isEmpty(appToken)) {
            this.error(ctx, "Application token is missing!");
            return false;
        }

        HashMap<String, Object> options = toMap(args.optJSONObject(1));
        preprocessOptions(options);
        HashMap<String, Object> wrapperInfo = new HashMap();
        wrapperInfo.put("type", "CORDOVA");
        wrapperInfo.put("version", BugseePluginVersion.VERSION);
        wrapperInfo.put("build", BugseePluginVersion.BUILD);
        options.put("wrapper_info", wrapperInfo);

        BugseeInternalAdapter.launch(cordova.getActivity(), appToken, options);

        ctx.success();
        return true;
    }

    private boolean relaunch(JSONArray args, final CallbackContext ctx) {
        HashMap<String, Object> options = toMap(args.optJSONObject(0));
        HashMap<String, Object> wrapperInfo = new HashMap();
        wrapperInfo.put("type", "CORDOVA");
        wrapperInfo.put("version", BugseePluginVersion.VERSION);
        wrapperInfo.put("build", BugseePluginVersion.BUILD);
        options.put("wrapper_info", wrapperInfo);

        Bugsee.relaunch(options);

        ctx.success();
        return true;
    }

    private boolean stop(final CallbackContext ctx) {
        Bugsee.stop();

        ctx.success();
        return true;
    }

    private boolean upload(JSONArray args, final CallbackContext ctx) {
        String summary = args.optString(0, "");
        String description = args.optString(1, "");
        int level = args.optInt(2, 2);

        IssueSeverity severity;

        switch (level) {
            case 1:
                severity = IssueSeverity.VeryLow;
                break;
            case 2:
                severity = IssueSeverity.Medium;
                break;
            case 3:
                severity = IssueSeverity.High;
                break;
            case 4:
                severity = IssueSeverity.Critical;
                break;
            case 5:
                severity = IssueSeverity.Blocker;
                break;
            default:
                severity = IssueSeverity.Medium;
        }

        Bugsee.upload(summary, description, severity);

        ctx.success();
        return true;
    }


    private boolean showReportDialog(JSONArray args, final CallbackContext ctx) {
        String summary = args.optString(0, "");
        String description = args.optString(1, "");
        int level = args.optInt(2, -1);

        IssueSeverity severity = null;
        switch (level) {
            case 1:
                severity = IssueSeverity.VeryLow;
                break;
            case 2:
                severity = IssueSeverity.Medium;
                break;
            case 3:
                severity = IssueSeverity.High;
                break;
            case 4:
                severity = IssueSeverity.Critical;
                break;
            case 5:
                severity = IssueSeverity.Blocker;
                break;
        }

        Bugsee.showReportDialog(summary, description, severity);

        ctx.success();
        return true;
    }


    private boolean event(JSONArray args, final CallbackContext ctx) {
        String name = args.optString(0);
        JSONObject jsonObject = args.optJSONObject(1);

        if (TextUtils.isEmpty(name)) {
            this.error(ctx, "Event name is missing!");
            return false;
        }

        if (jsonObject != null) {
            HashMap<String, Object> params = toMap(jsonObject);
            Bugsee.event(name, params);
        } else {
            Bugsee.event(name);
        }

        ctx.success();
        return true;
    }

    private boolean trace(JSONArray args, final CallbackContext ctx) {
        String name = args.optString(0);
        Object obj = args.opt(1);

        if (TextUtils.isEmpty(name)) {
            this.error(ctx, "Trace name is missing!");
            return false;
        }

        if (obj == null) {
            this.error(ctx, "Value is missing!");
            return false;
        }

        if (obj instanceof JSONObject) {
            HashMap<String, Object> value = toMap((JSONObject) obj);
            Bugsee.trace(name, value);
        }
        else
            Bugsee.trace(name, obj);

        ctx.success();
        return true;
    }

    private boolean pause(JSONArray args, final CallbackContext ctx) {

        Bugsee.pause();

        ctx.success();
        return true;
    }

    private boolean resume(JSONArray args, final CallbackContext ctx) {

        Bugsee.resume();

        ctx.success();
        return true;
    }

    private boolean log(JSONArray args, final CallbackContext ctx) {
        String message = args.optString(0);
        int level = args.optInt(1, 0);

        if (TextUtils.isEmpty(message)) {
            this.error(ctx, "Message is missing!");
            return false;
        }

        BugseeLogLevel bugseeLogLevel;
        switch(level) {
            case 5:
                bugseeLogLevel = BugseeLogLevel.Verbose;
                break;
            case 4:
                bugseeLogLevel = BugseeLogLevel.Debug;
                break;
            case 3:
                bugseeLogLevel = BugseeLogLevel.Info;
                break;
            case 2:
                bugseeLogLevel = BugseeLogLevel.Warning;
                break;
            case 1:
                bugseeLogLevel = BugseeLogLevel.Error;
                break;
            default:
                bugseeLogLevel = BugseeLogLevel.Info;
                break;
        }

        Bugsee.log(message, bugseeLogLevel);

        ctx.success();
        return true;
    }

    private boolean logNetworkEvent(JSONArray args, final CallbackContext ctx) {
        String networkJson = args.optString(0);

        if (TextUtils.isEmpty(networkJson)) {
            ctx.success();
            return true;
        }

        JSONObject parsedEvent;

        try {
            parsedEvent = new JSONObject(networkJson);
        } catch (JSONException e) {
            ctx.success();
            return true;
        }

        ExchangeNetworkEvent netEvent = new ExchangeNetworkEvent();

        String netEventType = parsedEvent.optString("net_type", "web");
        String eventType = "";

        if (netEventType == "websocket") {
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
        // netEvent.isFiltered = parsedEvent.optBoolean("isFiltered", false);
        netEvent.isSupplement = parsedEvent.optBoolean("isSupplement", false);

        netEvent.body = parsedEvent.isNull("body") ? null :
                parsedEvent.optString("body", "");
        netEvent.no_body_reason = parsedEvent.isNull("no_body_reason") ? null :
                parsedEvent.optString("no_body_reason", "");
        netEvent.error = parsedEvent.isNull("error") ? null :
                parsedEvent.optString("error", "");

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

        ctx.success();
        return true;
    }

    private boolean showFeedbackUI(JSONArray args, final CallbackContext ctx) {
        Bugsee.showFeedbackActivity(this.cordova.getActivity());

        ctx.success();
        return true;
    }

    private boolean setDefaultFeedbackGreeting(JSONArray args, final CallbackContext ctx) {
        String message = args.optString(0);

        if (TextUtils.isEmpty(message)) {
            this.error(ctx, "Message is missing!");
            return false;
        }

        Bugsee.setDefaultFeedbackGreeting(message);

        ctx.success();
        return true;
    }

    private boolean setAttribute(JSONArray args, final CallbackContext ctx) {
        String name = args.optString(0);

        if (TextUtils.isEmpty(name)) {
            this.error(ctx, "Attribute name is missing!");
            return false;
        }

        JSONObject jsonObject = args.optJSONObject(1);
        JSONArray jsonArray = args.optJSONArray(1);

        if (jsonObject != null) {
            HashMap<String, Object> value = toMap(jsonObject);
            Bugsee.setAttribute(name, value);
        } else {
            Bugsee.setAttribute(name, args.opt(1));
        }

        ctx.success();
        return true;
    }

    private boolean getAttribute(JSONArray args, final CallbackContext ctx) {
        String name = args.optString(0);

        if (TextUtils.isEmpty(name)) {
            this.error(ctx, "Attribute name is missing!");
            return false;
        }

        Object value = Bugsee.getAttribute(name);
        PluginResult result = null;

        if (value != null) {
            result = new PluginResult(PluginResult.Status.OK, value.toString());
        } else {
            result = new PluginResult(PluginResult.Status.OK, (String)null);
        }

        ctx.sendPluginResult(result);
        return true;
    }

    private boolean clearAttribute(JSONArray args, final CallbackContext ctx) {
        String name = args.optString(0);

        if (TextUtils.isEmpty(name)) {
            this.error(ctx, "Attribute name is missing!");
            return false;
        }

        Bugsee.clearAttribute(name);

        ctx.success();
        return true;
    }

    private boolean clearAllAttributes(JSONArray args, final CallbackContext ctx) {
        Bugsee.clearAllAttributes();

        ctx.success();
        return true;
    }

    private boolean setEmail(JSONArray args, final CallbackContext ctx) {
        String email = args.optString(0);

        if (TextUtils.isEmpty(email)) {
            this.error(ctx, "Email is missing!");
            return false;
        }

        Bugsee.setEmail(email);

        ctx.success();
        return true;
    }

    private boolean getEmail(JSONArray args, final CallbackContext ctx) {
        String email = Bugsee.getEmail();

        ctx.success(email);
        return true;
    }

    public boolean clearEmail(final CallbackContext ctx) {
        Bugsee.setEmail(null);

        ctx.success();
        return true;
    }

    private boolean logException(JSONArray args, final CallbackContext ctx) {
        String exceptionJson = args.optString(0);
        boolean isHandled = args.optBoolean(1);
        JSONObject options = args.optJSONObject(2);

        CordovaWebException ex = new CordovaWebException(exceptionJson);

        if (isHandled) {
            if (options != null) {
                ExceptionLoggingOptions exOptions = new ExceptionLoggingOptions();
                exOptions.setIncludeVideo(!options.optBoolean("includeVideo", true));
                exOptions.setExceptionDomain(options.optString("domain", ""));

                JSONArray jsonLabels = options.optJSONArray("labels");
                if (jsonLabels != null) {
                    ArrayList<String> labels = new ArrayList<>(jsonLabels.length());
                    for(int i = 0; i < jsonLabels.length(); i++) {
                        labels.add(jsonLabels.optString(i, ""));
                    }
                    exOptions.setLabels(labels);
                }

                JSONObject jsonMergingRules = options.optJSONObject("mergingRules");
                if (jsonMergingRules != null) {
                    int skipFrames = jsonMergingRules.optInt("skipFrames", -999);
                    if (skipFrames > 0) {
                        exOptions.Rules.setSkipFrames(skipFrames);
                    }
                }

                Bugsee.logException(ex, exOptions);
            } else {
                Bugsee.logException(ex);
            }
        } else {
            Bugsee.onUncaughtException(Thread.currentThread(), ex);
        }

        ctx.success();
        return true;
    }

    public boolean addSecureRect(JSONArray args, final CallbackContext ctx) {
        int left = args.optInt(0);
        int top = args.optInt(1);
        int width = args.optInt(2);
        int height = args.optInt(3);

        // Android operates with { left, top, right, bottom }
        Bugsee.addSecureRectangle(new Rect(left, top, left + width, top + height));

        ctx.success();
        return true;
    }

    public boolean removeSecureRect(JSONArray args, final CallbackContext ctx) {
        int left = args.optInt(0);
        int top = args.optInt(1);
        int width = args.optInt(2);
        int height = args.optInt(3);

        // Android operates with { left, top, right, bottom }
        Bugsee.removeSecureRectangle(new Rect(left, top, left + width, top + height));

        ctx.success();
        return true;
    }

    public boolean getAllSecureRects(final CallbackContext ctx) {
        ArrayList<Rect> secureRects = Bugsee.getAllSecureRectangles();
        int[][] rects = new int[secureRects.size()][];

        int i = 0;
        for (Rect rect : secureRects) {
            rects[i++] = new int[] { rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top };
        }

        JSONArray resultJson;

        try {
            resultJson = new JSONArray(rects);
        } catch (JSONException e) {
            resultJson = new JSONArray();
        }

        ctx.sendPluginResult(new PluginResult(PluginResult.Status.OK, resultJson));
        return true;
    }

    public boolean removeAllSecureRects(final CallbackContext ctx) {
        Bugsee.removeAllSecureRectangles();

        ctx.success();
        return true;
    }

    private boolean hideKeyboard(JSONArray args, final CallbackContext ctx) {
        // TBD

        ctx.success();
        return true;
    }

    public boolean captureViewHierarchy(final CallbackContext ctx) {
        Bugsee.captureViewHierarchy();

        ctx.success();
        return true;
    }

    public boolean getVersions(final CallbackContext ctx) {
        try {
            PackageManager packageManager = this.cordova.getActivity().getPackageManager();
            String packageName = this.cordova.getActivity().getPackageName();
            PackageInfo info = packageManager.getPackageInfo(packageName, 0);

            JSONObject jsonObject = new JSONObject();
            jsonObject.put("version", info.versionName);
            jsonObject.put("build", Integer.toString(info.versionCode));

            String jsonString = jsonObject.toString();

            ctx.success(jsonString);
        } catch (Exception e) {
            this.error(ctx, "Failed to get application version and build");
            return false;
        }

        return true;
    }
}
