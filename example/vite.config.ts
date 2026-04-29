import { defineConfig } from "vite";

export default defineConfig({
    build: {
        outDir: "dist",
        sourcemap: true,
        target: "es2018",
    },
    server: {
        host: true,
        port: 5173,
    },
});
