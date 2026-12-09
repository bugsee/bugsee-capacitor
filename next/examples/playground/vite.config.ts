import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // The app runs against the workspace source, never a registry copy.
  resolve: { alias: { 'bugsee-capacitor': fileURLToPath(new URL('../../packages/plugin/src/index.ts', import.meta.url)) } },
  build: { outDir: 'dist', target: 'es2020' },
});
