import { defineConfig } from "vitest/config";

// One config for Vite (dev server, build) and vitest (unit and integration tests).
// Ports live in src/shared/config; this file only mirrors the Vite dev port.
export default defineConfig({
  server: { port: 5173, host: true },
  test: {
    include: ["tests/**/*.test.ts", "src/**/*.test.ts", "tools/**/*.test.ts"],
    environment: "node",
  },
});
