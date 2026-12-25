import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Tests that import the package by name run against the workspace source (as the playground's Vite config does), so the suite
  // never depends on a prior build having produced packages/plugin/dist.
  resolve: { alias: [
      { find: /^@bugsee\/capacitor$/, replacement: fileURLToPath(new URL('./packages/plugin/src/index.ts', import.meta.url)) },
      { find: /^@bugsee\/capacitor\/testing$/, replacement: fileURLToPath(new URL('./packages/plugin/src/testing.ts', import.meta.url)) },
    ] },
});
