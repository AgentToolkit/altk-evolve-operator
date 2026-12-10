import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
export default defineConfig({
  base: "/ui/",
  resolve: {
    alias: {
      "~@ibm/plex": new URL("./node_modules/@ibm/plex", import.meta.url)
        .pathname,
    },
  },
  plugins: [react()],
  build: { outDir: "../evolve_runtime/ui/dist", emptyOutDir: true },
  server: { proxy: { "/api": "http://127.0.0.1:8000" } },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
    css: false,
  },
});
