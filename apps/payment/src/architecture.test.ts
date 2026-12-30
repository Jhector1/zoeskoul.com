import { platformOperations } from "@zoeskoul/provider-contracts";
import { readFileSync } from "node:fs";
const read = (file: string) => readFileSync(file, "utf8");
const registry = read("src/platform/handlers.mjs");
const table = Array.from(
  registry.matchAll(/"(GET|POST|PATCH) (web|zoebuild)\/([^"]+)":\s*(?:\(req\)\s*=>\s*)?(h\d+)\.(GET|POST|PATCH)/g),
);
test("all registered operations are unique and resolve to source handlers", () => {
  expect(table).toHaveLength(39);
  expect([...platformOperations].sort()).toEqual(Array.from(registry.matchAll(/"((?:GET|POST|PATCH) [^"]+)":/g), m => m[1]).sort());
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
    expect(product).toContain('platformRoute("' + caller + '","' + path + '",req' );
    expect(product).not.toMatch(/PAYMENT_DELEGATION|payment\/canonical|billing\./);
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

import {readdirSync} from "node:fs";
import {execFileSync} from "node:child_process";
test("no product or generator calls a provider or verifies raw payments",()=>{
  const violations:string[]=[];
  for(const dir of ["../web/src","../admin/src","../zoebuild/src","../../packages/build-materializer/src",
    "../../packages/build-template-registry/src","../../packages/build-ai/src"]){
    for(const file of readdirSync(dir,{recursive:true,encoding:"utf8"})){
      if(!/\.[cm]?[jt]sx?$/.test(file) || /(?:\.test\.|\.spec\.|__tests__\/)/.test(file))continue;
      const src=read(dir+"/"+file);
      if(/(?:from\s*|(?:require|import)\s*\(\s*)["'](?:stripe|square|@paypal\/[^'"]+)["']|api\.stripe\.com|connect\.square(?:up|upsandbox)\.com\/v2|new\s+Stripe\s*\(|\.constructEvent\s*\(|\bgetStripe\s*\(|\bstripe\.prices\.(?:retrieve|list)\s*\(|\bgrantAiCreditLot\s*\(/.test(src))violations.push(dir+"/"+file);
    }
  }
  expect(violations).toEqual([]);
  expect(read("../../packages/platform-server/src/payment/transport.ts")).not.toMatch(/return local\(|owner === "legacy"/);
  expect(read("canonical/zoebuild/operations/platformStripeProvider.ts")).not.toContain("zoeskoul_app");
  expect(read("canonical/zoebuild/operations/freeAccount.ts")).not.toContain("reconcileLegacyBuilderAccount");
  expect(read("../zoebuild/src/lib/billing/productionBuilderCheckoutPolicy.ts")).not.toContain("worker-platform-identity");
},30000);
test("portable and generated SDK sources match the canonical contract",()=>{
  execFileSync(process.execPath,["../../packages/provider-contracts/generate-payments.mjs","--check"]);
});
test("credential custody and release gates stay attached to public entry points",()=>{
 const merchant=read("src/app/internal/merchant/route.ts").replace(/\s/g,"");
 expect(merchant).toContain("configureStore(ownerId,awaitopenStoreCredential(actor,input))");
 expect(merchant).toContain("awaitsession(sessionHash)");
 const products=["../web/src","../admin/src","../accounts/src","../zoebuild/src","../../packages/build-materializer/src","../../packages/build-ai/src"];
 const violations:string[]=[];
 for(const dir of products)for(const file of readdirSync(dir,{recursive:true,encoding:"utf8"})){
  if(!/\.[cm]?[jt]sx?$/.test(file)||/(?:\.test\.|\.spec\.|__tests__\/)/.test(file))continue;
  const src=read(dir+"/"+file);
  if(/process\.env(?:\.|\[["'])(?:LEARNOIR_STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET|STRIPE_SECRET_KEY|PAYMENT_(?:STORE_INGRESS|VAULT_|CONNECT_KEY|CONNECT_WEBHOOK|APPLICATIONS_JSON|SQUARE_|MONCASH_))/.test(src)||
    /\.(?:merchantPayment|merchantRefund|paymentCredential|stripeEvent|subscription)\s*\.\s*(?:create|createMany|upsert|update|updateMany|delete|deleteMany)\s*\(/.test(src))violations.push(dir+"/"+file);
 }
 expect(violations).toEqual([]);
 for(const path of ["src/app/internal/store/route.ts","canonical/zoebuild/store/webhook.ts"]){
  expect(read(path)).toContain("storeVault(");
  expect(read(path)).not.toContain("createBuildSecretStore(");
 }
 expect(read("src/merchant/events.ts")).toContain("skipDuplicates: true");
 expect(read("src/merchant/applications.ts")).toContain("await authorizeScope(s)");
 expect(read("src/merchant/ledger.ts")).toContain("await binding(t)");
 expect(read("src/platform/consent.ts")).toContain("handlers[operation]");
},30000);
