import type { CapacitorConfig } from '@capacitor/cli';

// PLAYGROUND_CAPACITOR_HTTP=1 enables CapacitorHttp at the next `cap sync` (VALIDATION.md, "Network capture (wrapper)": the rows run both ways).
const capacitorHttp = process.env['PLAYGROUND_CAPACITOR_HTTP'] === '1';

const config: CapacitorConfig = {
  appId: 'com.bugsee.playground',
  appName: 'Bugsee Playground',
  webDir: 'dist',
  ...(capacitorHttp ? { plugins: { CapacitorHttp: { enabled: true } } } : {}),
};

export default config;
