import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    setupFiles: ["./scripts/simulator-setup.ts"],
    include: ["src/**/*.test.ts"],
    environment: "node",
    globals: true,
  },
});
