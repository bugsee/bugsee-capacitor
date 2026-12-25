package com.bugsee.capacitor;

import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

/** The real main looper. */
final class AndroidUiThread implements UiThread {
    private final Handler handler = new Handler(Looper.getMainLooper());

    @Override
    public boolean isCurrent() {
        return Looper.myLooper() == Looper.getMainLooper();
    }

    @Override
    public void post(final Runnable task) {
        handler.post(task);
    }

    @Override
    public long nowMs() {
        return SystemClock.elapsedRealtime();
    }
}
