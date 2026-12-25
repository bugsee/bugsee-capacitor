package com.getcapacitor;

import java.util.ArrayList;
import java.util.List;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** Test-only: a mocked Bridge whose (package-private) listener list is the given one, as BridgeWebViewClient reads it. */
public final class BridgeTestAccess {
    private BridgeTestAccess() {}

    public static Bridge bridgeWithListeners(final List<WebViewListener> listeners) {
        final Bridge bridge = mock(Bridge.class);
        when(bridge.getWebViewListeners()).thenReturn(new ArrayList<>(listeners));
        return bridge;
    }
}
