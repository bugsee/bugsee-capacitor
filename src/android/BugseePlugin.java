package com.bugsee.cordova;

import android.content.pm.PackageManager;
import android.text.TextUtils;
import android.graphics.Rect;
import com.bugsee.library.Bugsee;
import com.bugsee.library.BugseeInternalAdapter;
import com.bugsee.library.data.IssueSeverity;
import com.bugsee.library.events.BugseeLogLevel;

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
        if (object == null)
            return map;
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
        if ("launch".equals(action)) {
            return launch(args, ctx);
        } else if ("upload".equals(action)) {
            return upload(args, ctx);
        } else if ("showReportDialog".equals(action)) {
            return showReportDialog(args, ctx);
        } else if ("event".equals(action)) {
            return event(args, ctx);
        } else if ("trace".equals(action)) {
            return trace(args, ctx);
        } else if ("pause".equals(action)) {
            return pause(args, ctx);
        } else if ("resume".equals(action)) {
            return resume(args, ctx);
        } else if ("log".equals(action)) {
            return log(args, ctx);
        } else if ("showFeedbackUI".equals(action)) {
            return showFeedbackUI(args, ctx);
        } else if ("setDefaultFeedbackGreeting".equals(action)) {
            return setDefaultFeedbackGreeting(args, ctx);
        } else if ("setAttribute".equals(action)) {
            return setAttribute(args, ctx);
        } else if ("getAttribute".equals(action)) {
            return getAttribute(args, ctx);
        } else if ("clearAttribute".equals(action)) {
            return clearAttribute(args, ctx);
        } else if ("clearAllAttributes".equals(action)) {
            return clearAllAttributes(args, ctx);
        } else if ("setEmail".equals(action)) {
            return setEmail(args, ctx);
        } else if ("clearEmail".equals(action)) {
            return clearEmail(ctx);
        } else if ("getEmail".equals(action)) {
            return getEmail(args, ctx);
        } else if ("logException".equals(action)) {
            return logException(args, ctx);
        } else if ("getAppVersion".equals(action)) {
            return getAppVersion(ctx);
        } else if ("addSecureRect".equals(action)) {
            return addSecureRect(args, ctx);
        } else if ("removeSecureRect".equals(action)) {
            return removeSecureRect(args, ctx);
        } else if ("getAllSecureRects".equals(action)) {
            return getAllSecureRects(ctx);
        } else if ("removeAllSecureRects".equals(action)) {
            return removeAllSecureRects(ctx);
        }

        return true;
    }

    private boolean getAppVersion(final CallbackContext ctx) {
        PackageManager packageManager = this.cordova.getActivity().getPackageManager();

        try {
            ctx.success(packageManager.getPackageInfo(this.cordova.getActivity().getPackageName(), 0).versionName);
        } catch (PackageManager.NameNotFoundException e) {
            this.error(ctx, e.getMessage());
            return false;
        }
        
        return true;
    }

    private boolean launch(JSONArray args, final CallbackContext ctx) {
        String appToken = args.optString(0, "");

        if (TextUtils.isEmpty(appToken)) {
            this.error(ctx, "Application token is missing!");
            return false;
        }

        HashMap<String, Object> options = toMap(args.optJSONObject(1));
        HashMap<String, Object> wrapperInfo = new HashMap();
        wrapperInfo.put("type", "CORDOVA");
        wrapperInfo.put("version", BugseePluginVersion.VERSION);
        wrapperInfo.put("build", BugseePluginVersion.BUILD);
        options.put("wrapper_info", wrapperInfo);

        BugseeInternalAdapter.launch(cordova.getActivity(), appToken, options);

        ctx.success();

        return true;
    }

    private boolean upload(JSONArray args, final CallbackContext ctx) {
        String summary = args.optString(0);
        String description = args.optString(1, "");
        int level = args.optInt(2, 2);


        if (TextUtils.isEmpty(summary)) {
            this.error(ctx, "Summary is missing!");
            return false;
        }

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

        CordovaWebException ex = new CordovaWebException(exceptionJson);

        if (isHandled) {
            Bugsee.logException(ex);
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
}
