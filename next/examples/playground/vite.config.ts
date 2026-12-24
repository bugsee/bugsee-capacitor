import { bugseeVitePlugin } from '@bugsee/vite-plugin';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { singleCorePlugin } from './scripts/single-core.mjs';

// Source maps (see next/docs/source-maps.md). With BUGSEE_APP_TOKEN set, the build emits maps, stamps every bundle with a debug id, uploads the
// maps and deletes them, so none reaches the native projects. Without a token the plugin is not added and no map is emitted: the build is the
// same as before.
const token = process.env.BUGSEE_APP_TOKEN?.trim();

export default defineConfig({
  plugins: [react(), singleCorePlugin(), ...(token ? [bugseeVitePlugin({ appToken: token })] : [])],
  // The app runs against the workspace source, never a registry copy.
  // One @capacitor/core in the bundle (#155): the plugin source sits in the workspace, whose own copy (a development dependency, an older release)
  // would otherwise be bundled next to the app's. `dedupe` resolves every import of it from this project, so the plugin runs against the app's core,
  // as in a customer app (the package declares it as a peer dependency only). singleCorePlugin fails the build if a second copy still gets in.
  resolve: {
    alias: { 'bugsee-capacitor': fileURLToPath(new URL('../../packages/plugin/src/index.ts', import.meta.url)) },
    dedupe: ['@capacitor/core'],
  },
  build: { outDir: 'dist', target: 'es2020', sourcemap: Boolean(token) },
});
