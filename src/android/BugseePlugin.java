package com.bugsee.cordova;

import android.text.TextUtils;
import com.bugsee.library.Bugsee;
import com.bugsee.library.BugseeCordovaAdapter;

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
        } else if ("event".equals(action)) {
            return event(args, ctx);
        } else if ("trace".equals(action)) {
        } else if ("pause".equals(action)) {
        } else if ("resume".equals(action)) {
        } else if ("log".equals(action)) {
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

        BugseeCordovaAdapter.launch(cordova.getActivity(), appToken, options);

        ctx.success();

        return true;
    }

    private boolean event(JSONArray args, final CallbackContext ctx) {
        String name = args.optString(0, "");

        if (TextUtils.isEmpty(name)) {
            this.error(ctx, "Event name is missing!");
            return false;
        }

        Bugsee.event(name);

        ctx.success();

        return true;
    }
}