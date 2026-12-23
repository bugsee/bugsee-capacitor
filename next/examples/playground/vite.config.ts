import { bugseeVitePlugin } from '@bugsee/vite-plugin';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// Source maps (see next/docs/source-maps.md). With BUGSEE_APP_TOKEN set, the build emits maps, stamps every bundle with a debug id, uploads the
// maps and deletes them, so none reaches the native projects. Without a token the plugin is not added and no map is emitted: the build is the
// same as before.
const token = process.env.BUGSEE_APP_TOKEN?.trim();

export default defineConfig({
  plugins: [react(), ...(token ? [bugseeVitePlugin({ appToken: token })] : [])],
  // The app runs against the workspace source, never a registry copy.
  resolve: { alias: { 'bugsee-capacitor': fileURLToPath(new URL('../../packages/plugin/src/index.ts', import.meta.url)) } },
  build: { outDir: 'dist', target: 'es2020', sourcemap: Boolean(token) },
});
