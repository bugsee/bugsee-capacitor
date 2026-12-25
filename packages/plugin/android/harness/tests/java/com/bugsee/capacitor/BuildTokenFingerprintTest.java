package com.bugsee.capacitor;

import android.content.Context;
import android.content.res.AssetManager;

import org.junit.Test;

import java.io.ByteArrayInputStream;
import java.io.FileNotFoundException;
import java.nio.charset.StandardCharsets;

import static org.junit.Assert.assertEquals;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** The recorded build token fingerprint (A48): what is read from the app's assets, and what counts as a fingerprint. */
public class BuildTokenFingerprintTest {
    private static final String FP = "0123456789abcdef";

    private static Context appWith(final byte[] asset) throws Exception {
        final Context context = mock(Context.class);
        final AssetManager assets = mock(AssetManager.class);
        if (asset == null) {
            when(assets.open(BuildTokenFingerprint.ASSET_NAME)).thenThrow(new FileNotFoundException());
        } else {
            when(assets.open(BuildTokenFingerprint.ASSET_NAME)).thenReturn(new ByteArrayInputStream(asset));
        }
        when(context.getAssets()).thenReturn(assets);
        return context;
    }

    private static Context appWith(final String text) throws Exception {
        return appWith(text.getBytes(StandardCharsets.UTF_8));
    }

    @Test
    public void readsTheRecordedFingerprint() throws Exception {
        assertEquals(FP, BuildTokenFingerprint.recorded(appWith(FP)));
        assertEquals(FP, BuildTokenFingerprint.recorded(appWith("  " + FP + "\r\n")));
        assertEquals(FP, BuildTokenFingerprint.recorded(appWith(FP.toUpperCase(java.util.Locale.ROOT))));
    }

    @Test
    public void nothingRecordedIsTheEmptyString() throws Exception {
        assertEquals("", BuildTokenFingerprint.recorded(appWith((byte[]) null)));
        assertEquals("", BuildTokenFingerprint.recorded(appWith("")));
        assertEquals("", BuildTokenFingerprint.recorded(null));
        final Context noAssets = mock(Context.class);
        assertEquals("", BuildTokenFingerprint.recorded(noAssets));
        final Context broken = mock(Context.class);
        when(broken.getAssets()).thenThrow(new IllegalStateException());
        assertEquals("", BuildTokenFingerprint.recorded(broken));
    }

    @Test
    public void anythingThatIsNotAFingerprintIsNotPassedOn() throws Exception {
        assertEquals("", BuildTokenFingerprint.parse(null));
        assertEquals("", BuildTokenFingerprint.parse("0123456789abcde"));
        assertEquals("", BuildTokenFingerprint.parse("0123456789abcdef0"));
        assertEquals("", BuildTokenFingerprint.parse("0123456789abcdeg"));
        assertEquals("", BuildTokenFingerprint.parse("0123456789abcde\n"));
        assertEquals("", BuildTokenFingerprint.parse("a token that is not a fingerprint"));
        // A large file is read only up to a small bound and is not a fingerprint, even when it starts with one.
        final byte[] big = new byte[10000];
        java.util.Arrays.fill(big, (byte) 'a');
        System.arraycopy(FP.getBytes(StandardCharsets.UTF_8), 0, big, 0, FP.length());
        assertEquals("", BuildTokenFingerprint.recorded(appWith(big)));
    }
}
