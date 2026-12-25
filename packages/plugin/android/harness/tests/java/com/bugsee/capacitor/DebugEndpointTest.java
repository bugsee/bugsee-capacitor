package com.bugsee.capacitor;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Bundle;

import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.fail;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

public class DebugEndpointTest {
    private static String norm(final String raw) throws DebugEndpoint.Invalid {
        return DebugEndpoint.normalize(raw);
    }

    private static void invalid(final String raw) {
        try {
            norm(raw);
            fail("accepted " + raw);
        } catch (final DebugEndpoint.Invalid expected) {
            // ok
        }
    }

    @Test
    public void normalisesLikeThePeerWrappers() throws Exception {
        assertEquals("https://staging.example.invalid", norm("https://staging.example.invalid"));
        assertEquals("https://staging.example.invalid", norm("  https://staging.example.invalid/  "));
        assertEquals("https://staging.example.invalid", norm("https://staging.example.invalid/v2"));
        assertEquals("https://staging.example.invalid/api", norm("https://staging.example.invalid/api/v2/v2//"));
        assertEquals("http://10.0.2.2:8080", norm("HTTP://10.0.2.2:8080/"));
        assertEquals("https://v2.example.invalid", norm("https://v2.example.invalid"));
        assertEquals("http://[::1]:9", norm("http://[::1]:9"));
        assertEquals("http://bugsee_api:8000", norm("http://bugsee_api:8000/"));
        assertNull(norm(""));
        assertNull(norm("   "));
    }

    @Test
    public void refusesWhatIsNotAPlainHttpBaseUrl() {
        invalid("staging.example.invalid");
        invalid("ftp://staging.example.invalid");
        invalid("https://");
        invalid("https://user:pw@staging.example.invalid");
        invalid("https://staging.example.invalid?x=1");
        invalid("https://staging.example.invalid#f");
        invalid("https://staging.example.invalid/?");
        invalid("https://staging.example.invalid/#");
        invalid("https://staging example.invalid");
    }

    @Test
    public void aReleaseBuildIgnoresTheConfigurationWhateverItHolds() throws Exception {
        assertNull(DebugEndpoint.resolve("https://staging.example.invalid", false));
        assertNull(DebugEndpoint.resolve("not a url", false));
        assertEquals("https://staging.example.invalid", DebugEndpoint.resolve("https://staging.example.invalid/", true));
        assertNull(DebugEndpoint.resolve(null, true));
    }

    private static Context app(final int flags, final Object meta) throws Exception {
        final Context context = mock(Context.class);
        final ApplicationInfo own = mock(ApplicationInfo.class);
        own.flags = flags;
        when(context.getApplicationInfo()).thenReturn(own);
        when(context.getPackageName()).thenReturn("app.example");
        final PackageManager manager = mock(PackageManager.class);
        final ApplicationInfo withMeta = mock(ApplicationInfo.class);
        final Bundle bundle = mock(Bundle.class);
        when(bundle.get(DebugEndpoint.META_DATA_KEY)).thenReturn(meta);
        withMeta.metaData = bundle;
        when(manager.getApplicationInfo("app.example", PackageManager.GET_META_DATA)).thenReturn(withMeta);
        when(context.getPackageManager()).thenReturn(manager);
        return context;
    }

    @Test
    public void readsTheManifestEntryOnlyFromADebuggableApp() throws Exception {
        assertEquals("https://staging.example.invalid",
                DebugEndpoint.configured(app(ApplicationInfo.FLAG_DEBUGGABLE, "https://staging.example.invalid/v2")));
        assertNull(DebugEndpoint.configured(app(0, "https://staging.example.invalid")));
        assertNull(DebugEndpoint.configured(app(ApplicationInfo.FLAG_DEBUGGABLE, null)));
    }

    @Test
    public void aDebuggableAppWithABadEntryIsInvalidButAReleaseAppIsNot() throws Exception {
        try {
            DebugEndpoint.configured(app(ApplicationInfo.FLAG_DEBUGGABLE, "nonsense"));
            fail("accepted");
        } catch (final DebugEndpoint.Invalid expected) {
            // ok
        }
        assertNull(DebugEndpoint.configured(app(0, "nonsense")));
    }

    private static void assertUnreadable(final Context context) throws Exception {
        try {
            DebugEndpoint.configured(context);
            fail("went on to the default backend");
        } catch (final DebugEndpoint.Unreadable expected) {
            // ok: fail closed
        }
    }

    @Test
    public void theRefusalsCarryNoMessageNoCauseAndNoStack() {
        for (final Exception e : new Exception[] {new DebugEndpoint.Invalid(), new DebugEndpoint.Unreadable()}) {
            assertNull(e.getMessage());
            assertNull(e.getCause());
            assertEquals(0, e.getStackTrace().length);
        }
    }

    // The four-argument Exception constructor needs API 24; the plugin's minSdk is 22, where it would throw NoSuchMethodError.
    @Test
    public void theRefusalsUseNoConstructorAboveApi22() throws Exception {
        final String source = new String(java.nio.file.Files.readAllBytes(new java.io.File(TestSupport.pluginAndroidDir(),
                "src/main/java/com/bugsee/capacitor/DebugEndpoint.java").toPath()), java.nio.charset.StandardCharsets.UTF_8);
        assertEquals(false, source.contains("false, false)"));
    }

    @Test
    public void anAppWhoseFlagsCannotBeReadFailsClosed() throws Exception {
        assertUnreadable(mock(Context.class));
        final Context throwing = mock(Context.class);
        when(throwing.getApplicationInfo()).thenThrow(new IllegalStateException());
        assertUnreadable(throwing);
    }

    @Test
    public void aDebuggableAppWhoseMetadataCannotBeReadFailsClosed() throws Exception {
        final Context noManager = app(ApplicationInfo.FLAG_DEBUGGABLE, null);
        when(noManager.getPackageManager()).thenReturn(null);
        assertUnreadable(noManager);

        final Context missing = app(ApplicationInfo.FLAG_DEBUGGABLE, null);
        when(missing.getPackageManager().getApplicationInfo("app.example", PackageManager.GET_META_DATA))
                .thenThrow(new PackageManager.NameNotFoundException());
        assertUnreadable(missing);

        final Context nullInfo = app(ApplicationInfo.FLAG_DEBUGGABLE, null);
        when(nullInfo.getPackageManager().getApplicationInfo("app.example", PackageManager.GET_META_DATA)).thenReturn(null);
        assertUnreadable(nullInfo);

        final Context badBundle = app(ApplicationInfo.FLAG_DEBUGGABLE, null);
        final Bundle broken = mock(Bundle.class);
        when(broken.get(DebugEndpoint.META_DATA_KEY)).thenThrow(new RuntimeException());
        badBundle.getPackageManager().getApplicationInfo("app.example", PackageManager.GET_META_DATA).metaData = broken;
        assertUnreadable(badBundle);
    }

    @Test
    public void aReleaseAppIsNeverAskedForItsMetadata() throws Exception {
        final Context release = app(0, "https://staging.example.invalid");
        when(release.getPackageManager().getApplicationInfo("app.example", PackageManager.GET_META_DATA))
                .thenThrow(new PackageManager.NameNotFoundException());
        assertNull(DebugEndpoint.configured(release));
    }

    @Test
    public void aDebuggableAppWithNoMetadataAtAllHasNoEndpoint() throws Exception {
        final Context context = app(ApplicationInfo.FLAG_DEBUGGABLE, null);
        context.getPackageManager().getApplicationInfo("app.example", PackageManager.GET_META_DATA).metaData = null;
        assertNull(DebugEndpoint.configured(context));
    }

    // The same table runs against the Playground script and the iOS twin: the three validators accept and refuse the same inputs.
    @Test
    public void sharedTableOfRefusedAndAcceptedValues() throws Exception {
        for (final String bad : new String[] {
            "https://x.example:/",
            "https://x.example/a%zz",
            "https://ex%41mple.com",
            "https://exämple.com",
            "https://x.example/a b",
            "https://@x.example",
            "http:x.example",
            "https:///x.example",
            "https://x.example\\path",
            "https://x.example:99999",
            "https://x.example:0",
            "http\u017f://x.example",
            "https://x.example/\u212a"}) {
            invalid(bad);
        }
        assertEquals("http://[::1]:9", norm("http://[::1]:9"));
        assertEquals("https://x.example/a%20b", norm("https://x.example/a%20b/"));
        assertEquals("https://x.example:80", norm("https://x.example:0080"));
    }
}
