import { readFileSync } from "node:fs";
const read = (file: string) => readFileSync(file, "utf8");
const registry = read("src/platform/handlers.mjs");
const table = Array.from(
  registry.matchAll(/"(GET|POST|PATCH) (web|zoebuild)\/([^"]+)":\s*(?:\(req\)\s*=>\s*)?(h\d+)\.(GET|POST|PATCH)/g),
);
test("all registered operations are unique and resolve to source handlers", () => {
  expect(table).toHaveLength(37);
  expect(registry).toContain('"POST zoebuild/account/free": activateVerified');
  expect(new Set(table.map(([, method, caller, path]) => [method, caller, path].join(" "))).size).toBe(
    table.length,
  );
});
test.each(table.map(([, method, caller, path, alias, handler]) => [caller, path, method, alias, handler]))(
  "%s %s %s uses a canonical handler and a fenced product entry",
  async (caller, path, method, alias, handler) => {
    expect(handler).toBe(method);
    const file = caller + "/src/app/api/" + path.replace(/promotions\/edit$/, "promotions/[id]") + "/route";
    const canonical = "../../canonical/" + caller + "/" + path;
    expect(registry).toContain("import * as " + alias + ' from "' + canonical + '"');
    const product = read("../" + file + ".ts").replace(/\s/g, "");
    expect(product).toContain('platformRoute("' + caller + '","' + path + '",req,()=>billing.' + method);
    expect(product).not.toContain("PAYMENT_DELEGATION");
    const implementation = read("canonical/" + caller + "/" + path + ".ts");
    expect(implementation).toContain("export async function " + method + "(");
    expect(implementation).not.toContain("delegateBilling");
  },
);
test("Payment has no application route dependencies or optional flag bypass", () => {
  for (const path of ["src/platform/handlers.mjs", "src/platform/store.mjs"]) {
    expect(read(path)).not.toContain("/src/app/api/");
  }
  expect(read("../../packages/platform-server/src/payment/transport.ts")).not.toContain("PAYMENT_DELEGATION");
});
test("public webhook uses the same ledger and builder client gets no provider credentials", () => {
  const handler = read("src/app/webhooks/platform/stripe/route.ts");
  expect(handler).toContain('routes["POST web/stripe/webhook"]');
  expect(handler).not.toContain("constructEvent");
  const client = read("../zoebuild/src/app/[locale]/projects/[buildProjectId]/MerchantConnections.tsx");
  expect(client).not.toMatch(/process\.env|payment\/transport|refresh_token|client_secret|access_token/);
  expect(read("src/platform/store.mjs")).toContain("POST as webhook");
});
