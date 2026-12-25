package com.bugsee.capacitor;

import com.getcapacitor.WebViewListener;

/**
 * Keeps the {@link PageListener} registered with Capacitor's bridge. Capacitor runs
 * {@code Plugin.load()} inside the {@code Bridge} constructor, and {@code Bridge.Builder.create()}
 * then replaces the bridge's listener list, so a listener added in {@code load()} is dropped.
 * This class registers in {@code load()} as before and then, once construction has finished
 * (a UI-thread post, or the first plugin call if that comes first), registers again, idempotently
 * (remove, then add). That first re-registration also treats the navigation that started during
 * construction as a page start, because its start callback may have been lost with the old list.
 */
final class PageListenerRegistration {
    /** The listener list of the bridge. */
    interface Target {
        void add(WebViewListener listener);

        void remove(WebViewListener listener);
    }

    private final Target target;
    private final WebViewListener listener;
    private final BridgeGlue glue;
    private final UiThread ui;
    private boolean settled;
    private boolean pending;

    PageListenerRegistration(final Target target, final WebViewListener listener, final BridgeGlue glue,
                             final UiThread ui) {
        this.target = target;
        this.listener = listener;
        this.glue = glue;
        this.ui = ui;
    }

    /** From {@code Plugin.load()}: register now and again after construction. */
    void onLoad() {
        target.add(listener);
        schedule();
    }

    /** From every plugin method entry: makes sure the re-registration has been scheduled. Cheap once settled. */
    void ensureRegistered() {
        schedule();
    }

    private void schedule() {
        synchronized (this) {
            if (settled || pending) {
                return;
            }
            pending = true;
        }
        ui.post(this::settle);
    }

    /** UI thread (the thread that iterates the bridge's list): idempotent re-registration, once. */
    private void settle() {
        synchronized (this) {
            pending = false;
            if (settled) {
                return;
            }
            settled = true;
        }
        target.remove(listener);
        target.add(listener);
        glue.onMissedPageStart(); // no-op with the commit hook; otherwise the start lost with the old list
    }
}
