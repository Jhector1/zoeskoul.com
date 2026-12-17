import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const base = "src/app/api/build/projects/[buildProjectId]/commerce/providers/shopify/oauth/[environment]";
function source(path: string) { return readFileSync(resolve(__dirname, "../../..", path), "utf8"); }

describe("Shopify OAuth HTTP route boundaries", () => {
  it("reuses Zoéskoul authentication and project ownership", () => {
    const access = source("src/lib/commerce/shopifyOAuthRouteAccess.ts");
    expect(access).toContain("loadCurrentBuildAccessSnapshot(request,{requireAuthority:true})");
    expect(access).toContain("getBuildProjectCommand({");
    expect(access).toContain("commerceStore.findUnique");
    expect(access).toContain('environment==="test"?{allowUncommitted:true}:undefined');
    expect(source("src/app/api/build/projects/[buildProjectId]/commerce/providers/route.ts")).toContain("{ allowUncommitted: true }");
    expect(source("src/app/api/build/projects/[buildProjectId]/commerce/providers/route.ts")).toContain("authorization.project.sourceVersion>0");
    expect(source(`${base}/start/route.ts`)).toContain("requireShopifyOAuthOwnedProject(prisma, request, buildProjectId, environment)");
  });
  it("requires same-origin POST, rate limits, and a secure nonce binding cookie", () => {
    const route = source(`${base}/start/route.ts`);
    expect(route).toContain("enforceSameOriginPost(request)");
    expect(route).toContain("trustedShopifyOAuthOrigin(resolveZoeBuildOrigins().zoebuildOrigin)");
    expect(route).toContain("rateLimit(");
    expect(route).toContain("sealShopifyInstallContext");
    expect(route).toContain("response.cookies.set(SHOPIFY_INSTALL_COOKIE,context,shopifyInstallCookieOptions)");
    const install=source("src/app/api/build/commerce/providers/shopify/oauth/install/route.ts");
    expect(install).toContain("verifyShopifyInstallationRequest(url.href,secret)");
    expect(install).toContain("shopifyOAuthBrowserCookie(flow.browserBinding)");
  });
  it("bootstraps only on an explicitly rate-limited owner start, never on status or callback",()=>{
    const start=source(`${base}/start/route.ts`), callback=source("src/app/api/build/commerce/providers/shopify/oauth/callback/route.ts"),providers=source("src/app/api/build/projects/[buildProjectId]/commerce/providers/route.ts");
    const install=source("src/app/api/build/commerce/providers/shopify/oauth/install/route.ts");
    expect(start).not.toContain("ensureShopifyOAuthOwnedStore");
    expect(start.indexOf("sealShopifyInstallContext({projectId:")).toBeGreaterThan(start.indexOf("const limited = await rateLimit"));
    expect(install.indexOf("const storeId=await ensureShopifyOAuthOwnedStore")).toBeGreaterThan(install.indexOf("requireShopifyOAuthOwnedProject(prisma,request,context.projectId,context.environment)"));
    expect(callback).not.toContain("ensureShopifyOAuthOwnedStore");
    expect(providers).toContain("store ? await publicStoreSnapshot(store,buildProjectId) : null");
    expect(providers).not.toContain("ensureShopifyOAuthOwnedStore");
  });
  it("uses one stable callback and resolves the project from a pending hashed state", () => {
    const route = source("src/app/api/build/commerce/providers/shopify/oauth/callback/route.ts");
    expect(route).toContain('createHash("sha256").update(stateValues[0])');
    expect(route).toContain("requireShopifyOAuthOwnedStore(prisma, request, pending.buildProjectId, pending.environment)");
    expect(route).toContain("completeShopifyOAuthFlow({");
    expect(route).toContain("request.cookies.get(SHOPIFY_OAUTH_BINDING_COOKIE)");
    expect(route).toContain('SHOPIFY_OAUTH_BINDING_COOKIE, ""');
    expect(route).not.toContain('searchParams.get("redirect")');
  });
  it("uses the same distribution gate before every new OAuth operation and in presentation",()=>{
    const start=source(`${base}/start/route.ts`),install=source("src/app/api/build/commerce/providers/shopify/oauth/install/route.ts"),callback=source("src/app/api/build/commerce/providers/shopify/oauth/callback/route.ts");
    expect(start.indexOf("configuredShopifyInstallationUrl(origin,environment)")).toBeLessThan(start.indexOf("sealShopifyInstallContext({projectId:"));
    expect(install.indexOf("configuredShopifyInstallationUrl(origin,context.environment)")).toBeLessThan(install.indexOf("const storeId=await ensureShopifyOAuthOwnedStore"));
    expect(callback.indexOf("configuredShopifyInstallationUrl(origin,pending.environment)")).toBeLessThan(callback.indexOf("await completeShopifyOAuthFlow({"));
    expect(source("src/app/api/build/projects/[buildProjectId]/commerce/providers/route.ts")).toContain("!!configuredShopifyInstallationUrl(");
    expect(source("src/lib/commerce/shopifyConnectorAuthorization.ts")).toContain("!!configuredShopifyInstallationUrl(");
  });
  it("registers Shopify through the canonical runtime", () => {
    const runtime = source("src/lib/commerce/commerceRuntimeRegistry.ts");
    expect(runtime).toContain("registerCommerceProviderAdapter(SHOPIFY_RUNTIME_REGISTRATION)");
  });
});
