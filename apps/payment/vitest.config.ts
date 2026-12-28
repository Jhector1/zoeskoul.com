import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    setupFiles: ["./scripts/no-network.cjs"],
    include: ["src/**/*.test.ts"],
    environment: "node",
    globals: true,
  },
});
