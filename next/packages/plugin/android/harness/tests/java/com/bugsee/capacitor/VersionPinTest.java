package com.bugsee.capacitor;

import org.json.JSONObject;
import org.junit.Test;

import java.io.File;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/** The wrapper version constant is guarded against packages/plugin/package.json. */
public class VersionPinTest {
    @Test
    public void versionConstantEqualsPackageJson() throws Exception {
        final File pkg = new File(System.getProperty("bugsee.pluginDir"), "package.json");
        assertTrue("cannot find " + pkg, pkg.isFile());
        final JSONObject json = new JSONObject(TestSupport.read(pkg));
        assertEquals(json.getString("version"), WrapperIdentity.WRAPPER_VERSION);
    }

    @Test
    public void theTypeConstantIsTheProvisionalOne() {
        // Provisional (owner decision pending). The root test compares this with the TS and iOS copies.
        assertEquals("capacitor", WrapperIdentity.WRAPPER_TYPE);
    }
}
