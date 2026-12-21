import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Tests that import the package by name run against the workspace source (as the playground's Vite config does), so the suite
  // never depends on a prior build having produced packages/plugin/dist.
  resolve: { alias: { 'bugsee-capacitor': fileURLToPath(new URL('./packages/plugin/src/index.ts', import.meta.url)) } },
});
