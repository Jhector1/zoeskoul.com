import { readFileSync } from "node:fs";
import { vi } from "vitest";
import { delegateBilling } from "@zoeskoul/platform-server/payment";

const findUnique = vi.hoisted(() => vi.fn());
vi.mock("@zoeskoul/db", () => ({ prisma: { paymentAuthority: { findUnique } } }));
const read = (file: string) => readFileSync(file, "utf8");
const registry = read("src/platform/handlers.mjs");
const table = Array.from(
  registry.matchAll(/"(GET|POST|PATCH) (web|zoebuild)\/([^"]+)":\s*(?:\(req\)\s*=>\s*)?(h\d+)\.(GET|POST|PATCH)/g),
);
test("all registered operations are unique and resolve to source handlers", () => {
  expect(table).toHaveLength(32);
  expect(registry).toContain('"POST zoebuild/account/free": activateVerified');
  expect(new Set(table.map(([, method, caller, path]) => [method, caller, path].join(" "))).size).toBe(
    table.length,
  );
});
test.each(table.map(([, method, caller, path, alias, handler]) => [caller, path, method, alias, handler]))(
  "%s %s %s stays on its original handler unless enrolled",
  async (caller, path, method, alias, handler) => {
    expect(handler).toBe(method);
    const file = caller + "/src/app/api/" + path.replace(/promotions\/edit$/, "promotions/[id]") + "/route";
    const canonical = "../../canonical/" + caller + "/" + path;
    if (registry.includes("import * as " + alias + ' from "' + canonical + '"')) {
      const product = read("../" + file + ".ts").replace(/\s/g, "");
      expect(product).toContain('platformRoute("' + caller + '","' + path + '",req,()=>billing.' + method);
      expect(product).not.toContain("PAYMENT_DELEGATION");
      const implementation = read("canonical/" + caller + "/" + path + ".ts");
      expect(implementation).toContain("export async function " + method + "(");
      expect(implementation).not.toContain("delegateBilling");
      return;
    }
    expect(registry).toContain("import * as " + alias + ' from "../../../' + file + '"');
    const entry = read("../" + file + ".ts")
      .split("export async function " + method + "(")[1]
      .split("export async function")[0]
      .replace(/\s/g, "");
    expect(entry).toContain("if(process.env.PAYMENT_DELEGATION){");
    expect(entry).toContain('awaitdelegateBilling("' + caller + '","' + path + '",');
    expect(entry).toContain("if(delegated)returndelegated;");
    vi.stubEnv("PAYMENT_DELEGATION", undefined);
    try {
      const req = new Request("https://example.test/api/" + path, {
        method,
        ...(method === "GET" ? {} : { body: "{}" }),
      });
      expect(await delegateBilling(caller as "web" | "zoebuild", path, req)).toBeUndefined();
      vi.stubEnv("PAYMENT_DELEGATION", "fenced");
      vi.stubEnv("PAYMENT_PLATFORM_GENERATION", "4");
      vi.stubEnv("PAYMENT_ENVIRONMENT", "test");
      vi.stubEnv("PAYMENT_INTERNAL_ORIGIN", "https://payment.internal");
      vi.stubEnv("PAYMENT_KEY_" + caller.toUpperCase(), "11".repeat(32));
      const send = vi.fn(async () => new Response("delegated", { status: 202 }));
      vi.stubGlobal("fetch", send);
      const call = () => delegateBilling(caller as "web" | "zoebuild", path, req);
      findUnique.mockResolvedValueOnce({ owner: "legacy", environment: "test" });
      expect(await call()).toBeUndefined();
      for (const row of [
        null,
        { owner: "payment", environment: "live" },
        { owner: "frozen", environment: "test" },
      ]) {
        findUnique.mockResolvedValueOnce(row);
        expect((await call())?.status).toBe(503);
      }
      expect(send).not.toHaveBeenCalled();
      expect(req.bodyUsed).toBe(false);
      findUnique.mockResolvedValueOnce({ owner: "payment", environment: "test" });
      expect((await call())?.status).toBe(202);
      expect(send).toHaveBeenCalledExactlyOnceWith(
        "https://payment.internal/internal/platform/" + caller + "/" + path,
        expect.objectContaining({ method, redirect: "manual" }),
      );
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  },
);
test("public webhook uses the same ledger and builder client gets no provider credentials", () => {
  const handler = read("src/app/webhooks/platform/stripe/route.ts");
  expect(handler).toContain('routes["POST web/stripe/webhook"]');
  expect(handler).not.toContain("constructEvent");
  const client = read("../zoebuild/src/app/[locale]/projects/[buildProjectId]/MerchantConnections.tsx");
  expect(client).not.toMatch(/process\.env|payment\/transport|refresh_token|client_secret|access_token/);
  expect(read("src/platform/store.mjs")).toContain("POST as webhook");
});
