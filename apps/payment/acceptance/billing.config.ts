import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import { createRequire } from "node:module";
const web = resolve("../web");
const fromWeb = createRequire(resolve(web,"package.json"));
export default defineConfig({
  resolve: { alias: {
    "@/lib/auth/buildHandoff": resolve("../zoebuild/src/lib/auth/buildHandoff.ts"),
    "@/lib/appOrigins": resolve("../zoebuild/src/lib/appOrigins.ts"),
    "@": resolve(web,"src"),
    "server-only": resolve(web,"src/test/serverOnly.ts"),
    "next-auth/jwt": fromWeb.resolve("next-auth/jwt"),
  }},
  test: { include: ["acceptance/billing.test.ts"], environment:"node", testTimeout:60000 },
});
