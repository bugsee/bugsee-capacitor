import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
    appId: "com.bugsee.capacitor.example",
    appName: "Bugsee Capacitor Example",
    webDir: "dist",
    bundledWebRuntime: false,
    server: {
        androidScheme: "https",
        // Useful during dev — point at the running vite server.
        // Comment out for prod builds.
        // url: 'http://192.168.1.2:5173',
        // cleartext: true,
    },
};

export default config;
