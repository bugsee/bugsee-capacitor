package com.bugsee.cordova;

import android.text.TextUtils;
import com.bugsee.library.Bugsee;
import com.bugsee.library.BugseeInternalAdapter;
import com.bugsee.library.data.IssueSeverity;
import com.bugsee.library.events.BugseeLogLevel;

import org.apache.cordova.CordovaPlugin;
import org.apache.cordova.CallbackContext;
import org.apache.cordova.LOG;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.Iterator;


public class BugseePlugin extends CordovaPlugin {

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
}
