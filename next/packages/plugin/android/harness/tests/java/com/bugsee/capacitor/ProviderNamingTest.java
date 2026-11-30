package com.bugsee.capacitor;

import com.bugsee.library.BugseeExtensionInitProviderBase;

import org.junit.Test;
import org.w3c.dom.Element;
import org.w3c.dom.Node;
import org.w3c.dom.NodeList;

import java.io.File;
import java.util.Arrays;
import java.util.List;
import java.util.regex.Pattern;

import javax.xml.parsers.DocumentBuilderFactory;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

/**
 * The early provider must survive the Bugsee Gradle plugin: plugin 4.0.6 strips providers by
 * REGEX, 4.0.7 and 4.1.1 strip a fixed list of nine class names (read from the published plugin
 * jars). We guard against both, and against any future growth of the list towards our name by
 * keeping the stricter regex rule.
 */
public class ProviderNamingTest {
    /** Plugin <= 4.0.6 (published plugin jar). */
    static final Pattern STRIP_REGEX = Pattern.compile("^.*\\.Bugsee[A-Za-z0-9_]+InitProvider$");

    /** Plugin 4.0.7 and 4.1.1  (published plugin jar). */
    static final List<String> STRIPPED_BY_411 = Arrays.asList(
            "com.bugsee.library.BugseeFeedbackInitProvider",
            "com.bugsee.library.BugseeRemotingInitProvider",
            "com.bugsee.library.compose.BugseeComposeInitProvider",
            "com.bugsee.library.BugseeNdkInitProvider",
            "com.bugsee.library.BugseeOkHttpInitProvider",
            "com.bugsee.library.BugseeKtor2InitProvider",
            "com.bugsee.library.BugseeKtor3InitProvider",
            "com.bugsee.library.BugseeCronetInitProvider",
            "com.bugsee.library.BugseeLeakInitProvider");

    private static boolean survivesPlugin(final String fqn) {
        return !STRIP_REGEX.matcher(fqn).matches() && !STRIPPED_BY_411.contains(fqn);
    }

    @Test
    public void theGuardIsNotVacuous() {
        // Every name the plugin strips is caught by the regex, and the guard rejects a name that would be stripped.
        for (final String stripped : STRIPPED_BY_411) {
            assertTrue(stripped, STRIP_REGEX.matcher(stripped).matches());
            assertFalse(stripped, survivesPlugin(stripped));
        }
        assertFalse(survivesPlugin("com.bugsee.capacitor.BugseeWrapperInitProvider"));
    }

    @Test
    public void providerClassNameSurvivesTheGradlePlugin() {
        final String fqn = WrapperEarlyRegistrationProvider.class.getName();
        assertEquals("WrapperEarlyRegistrationProvider", WrapperEarlyRegistrationProvider.class.getSimpleName());
        assertTrue(fqn, survivesPlugin(fqn));
    }

    @Test
    public void providerExtendsTheSdkBase() {
        assertTrue(BugseeExtensionInitProviderBase.class.isAssignableFrom(WrapperEarlyRegistrationProvider.class));
    }

    @Test
    public void manifestDeclaresTheProviderAndTheHold() throws Exception {
        final File file = new File(TestSupport.pluginAndroidDir(), "src/main/AndroidManifest.xml");
        final DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
        factory.setNamespaceAware(true);
        final org.w3c.dom.Document doc = factory.newDocumentBuilder().parse(file);
        final String ns = "http://schemas.android.com/apk/res/android";

        final NodeList providers = doc.getElementsByTagName("provider");
        assertEquals(1, providers.getLength());
        final Element provider = (Element) providers.item(0);
        final String name = provider.getAttributeNS(ns, "name");
        assertEquals(WrapperEarlyRegistrationProvider.class.getName(), name);
        assertTrue(name, survivesPlugin(name));
        assertEquals("200", provider.getAttributeNS(ns, "initOrder"));
        assertEquals("false", provider.getAttributeNS(ns, "exported"));

        boolean hold = false;
        final NodeList metas = doc.getElementsByTagName("meta-data");
        for (int i = 0; i < metas.getLength(); i++) {
            final Node n = metas.item(i);
            final Element meta = (Element) n;
            if ("com.bugsee.wrapper-hold".equals(meta.getAttributeNS(ns, "name"))) {
                assertEquals("true", meta.getAttributeNS(ns, "value"));
                hold = true;
            }
        }
        assertTrue("wrapper-hold meta-data", hold);
        assertNotNull(provider);
    }
}
