package com.bugsee.capacitor;

import android.content.Context;
import android.content.SharedPreferences;

/** Keeps the report handler's phases (A52) in the app's own preferences: two bits under one key, nothing else. */
final class PreferencesMarker implements ReportHandlerState.Marker {
    static final String FILE = "com.bugsee.capacitor.reporthandler";
    static final String KEY = "phases";

    private final Context context;

    PreferencesMarker(final Context context) {
        this.context = context;
    }

    private SharedPreferences prefs() {
        return context.getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    @Override
    public int load() {
        return prefs().getInt(KEY, 0);
    }

    @Override
    public void save(final int phases) {
        // commit, not apply: the flags are normally on disk before setReportHandler resolves, so a process that ends right after does not lose them.
        // Best effort: a write that fails (a full or unwritable disk) is only logged, by class, and setReportHandler still resolves.
        if (!prefs().edit().putInt(KEY, phases).commit()) {
            throw new IllegalStateException();
        }
    }
}
