import {describe,it,expect,vi} from "vitest";
vi.mock("server-only",()=>({}));
import {createHmac} from "node:crypto";
import {configuredShopifyInstallationUrl,shopifyInstallationUrl,sealShopifyInstallContext,openShopifyInstallContext} from "./shopifyInstallationContext";
import {verifyShopifyInstallationRequest} from "./shopifyOAuthCallbackBoundary";
import {parseShopifyPermissionPlan,shopifyPermissionFlags} from "./shopifyPermissionPlan";
const secret="fixture-secret",sessionHash="a".repeat(64),now=1796922000000;
const context={projectId:"project_a",sessionHash,environment:"test" as const,executionId:null,...shopifyPermissionFlags([])};
describe("Shopify installation and permission context",()=>{
 it("allows only configured Shopify distribution links",()=>{expect(shopifyInstallationUrl("https://apps.shopify.com/zoebuild","app")).toBe("https://apps.shopify.com/zoebuild");expect(shopifyInstallationUrl("https://admin.shopify.com/oauth/install_custom_app?client_id=app","app")).not.toBeNull();for(const u of ["https://evil.test/zoebuild","https://apps.shopify.com.evil.test/zoebuild","https://apps.shopify.com/zoebuild?redirect=evil","https://admin.shopify.com/oauth/install_custom_app?client_id=wrong","https://admin.shopify.com/admin/oauth/authorize","http://apps.shopify.com/zoebuild"])expect(shopifyInstallationUrl(u,"app")).toBeNull();});
 it("binds installation context to same authenticated browser session and expiry",()=>{const sealed=sealShopifyInstallContext(context,secret,now);expect(openShopifyInstallContext(sealed,secret,sessionHash,now)).toMatchObject(context);for(const [v,k,h,t] of [[sealed,secret,"b".repeat(64),now],[sealed,"wrong",sessionHash,now],[sealed,secret,sessionHash,now+900001],[sealed+"x",secret,sessionHash,now]] as const)expect(()=>openShopifyInstallContext(v,k,h,t)).toThrow();});
 it("authenticates Shopify-provided shop, rejects tampering and duplicate query parameters",()=>{const query="shop=fixture.myshopify.com&timestamp="+now/1000;const signature=createHmac("sha256",secret).update(query).digest("hex");const url="https://editor.example/api/install?"+query+"&hmac="+signature;expect(verifyShopifyInstallationRequest(url,secret,new Date(now))).toBe("fixture.myshopify.com");for(const bad of [url.replace("fixture.myshopify.com","other.myshopify.com"),url+"&shop=fixture.myshopify.com",url+"&code=unexpected"])expect(()=>verifyShopifyInstallationRequest(bad,secret,new Date(now))).toThrow();});
 it("only accepts supported permission groups, defaults to no optional access",()=>{expect(shopifyPermissionFlags([])).toEqual({contentAccess:false,metaobjectWriteAccess:false,productMetadataAccess:false,filePublishAccess:false});expect(shopifyPermissionFlags(["metaobject_write"])).toMatchObject({contentAccess:true,metaobjectWriteAccess:true,filePublishAccess:false});expect(parseShopifyPermissionPlan(["write_customers"])).toBeNull();expect(parseShopifyPermissionPlan(["content_read","content_read"])).toBeNull();});
});

describe("Shopify developer store selector",()=>{
 const client="fixture_app",scope={origin:"https://zoebuild-editor.localhost",environment:"test" as const,development:true};
 const u="https://admin.shopify.com/?organization_id=123&no_redirect=true&redirect=/oauth/redirect_from_developer_dashboard?client_id%3Dfixture_app";
 it("accepts the dashboard-issued selector only for the configured local test application",()=>{expect(shopifyInstallationUrl(u,client,scope)).toBe(u);expect(shopifyInstallationUrl(u,client)).toBeNull();expect(shopifyInstallationUrl(u,client,{...scope,development:false})).toBeNull();expect(shopifyInstallationUrl(u,client,{...scope,environment:"live"})).toBeNull();expect(shopifyInstallationUrl(u,client,{...scope,origin:"https://build.example.com"})).toBeNull();});
 it("rejects altered app identity, redirect, host, query and local origin",()=>{for(const bad of [u.replace("fixture_app","other"),u+"&redirect=evil",u+"&organization_id=456",u+"&extra=1",u.replace("organization_id=123","organization_id=abc"),u.replace("no_redirect=true","no_redirect=false"),u.replace("/oauth/redirect_from_developer_dashboard","https://evil.test"),u+"%26next%3Dhttps%3A%2F%2Fevil.test",u.replace("admin.shopify.com","admin.shopify.com.evil.test"),u.replace("https:","http:"),u+"#fragment"])expect(shopifyInstallationUrl(bad,client,scope)).toBeNull();for(const origin of ["http://localhost","https://localhost.evil.test","https://user@localhost","https://localhost:444","https://localhost/path"])expect(shopifyInstallationUrl(u,client,{...scope,origin})).toBeNull();});
});

describe("production Shopify distribution boundary",()=>{
 const origin="https://build.example.com", listing="https://apps.shopify.com/zoebuild";
 const env={NODE_ENV:"production",ZOEBUILD_SHOPIFY_OAUTH_ROUTES_ENABLED:"true",ZOEBUILD_SHOPIFY_CLIENT_ID:"fixture_app",ZOEBUILD_SHOPIFY_CLIENT_SECRET:"fixture_secret",ZOEBUILD_SHOPIFY_INSTALL_URL:listing} as const;
 it("uses one approved public listing for both private preview and live project onboarding",()=>{
  for(const environment of ["test","live"] as const)expect(configuredShopifyInstallationUrl(origin,environment,env)).toBe(listing);
 });
 it("denies missing release authorization and credentials",()=>{
  for(const overrides of [{ZOEBUILD_SHOPIFY_OAUTH_ROUTES_ENABLED:undefined},{ZOEBUILD_SHOPIFY_OAUTH_ROUTES_ENABLED:"false"},{ZOEBUILD_SHOPIFY_OAUTH_ROUTES_ENABLED:"1"},{ZOEBUILD_SHOPIFY_CLIENT_ID:undefined},{ZOEBUILD_SHOPIFY_CLIENT_SECRET:" "},{ZOEBUILD_SHOPIFY_CLIENT_ID:" fixture_app"}])expect(configuredShopifyInstallationUrl(origin,"test",{...env,...overrides})).toBeNull();
  // Deliberately simulate an incomplete runtime environment despite Next.js's required NODE_ENV type.
  const missingNodeEnv: Partial<NodeJS.ProcessEnv> = {...env};
  Reflect.deleteProperty(missingNodeEnv,"NODE_ENV");
  expect(configuredShopifyInstallationUrl(origin,"test",missingNodeEnv as NodeJS.ProcessEnv)).toBeNull();
 });
 it("never treats a custom app or developer dashboard selector as public distribution",()=>{
  for(const raw of ["https://admin.shopify.com/oauth/install_custom_app?client_id=fixture_app","https://admin.shopify.com/?organization_id=123&no_redirect=true&redirect=/oauth/redirect_from_developer_dashboard?client_id%3Dfixture_app",listing+"?redirect=evil","https://apps.shopify.com.evil.test/zoebuild"])expect(configuredShopifyInstallationUrl(origin,"test",{...env,ZOEBUILD_SHOPIFY_INSTALL_URL:raw})).toBeNull();
 });
 it("rejects local and malformed production editor origins",()=>{
  for(const bad of ["https://localhost","https://editor.localhost","https://127.0.0.1","https://[::1]","https://10.0.0.1","http://build.example.com","https://build.example.com:444","https://build.example.com/path","https://user@build.example.com","https://build.example.com?x=1","https://editor.internal"])expect(configuredShopifyInstallationUrl(bad,"live",env)).toBeNull();
 });
 it("preserves local developer selector without a production flag",()=>{
  const raw="https://admin.shopify.com/?organization_id=123&no_redirect=true&redirect=/oauth/redirect_from_developer_dashboard?client_id%3Dfixture_app";
  const dev={...env,NODE_ENV:"development",ZOEBUILD_SHOPIFY_OAUTH_ROUTES_ENABLED:undefined,ZOEBUILD_SHOPIFY_INSTALL_URL:raw} satisfies NodeJS.ProcessEnv;
  expect(configuredShopifyInstallationUrl("https://editor.localhost","test",dev)).toBe(raw);
  expect(configuredShopifyInstallationUrl("https://editor.localhost","live",dev)).toBeNull();
 });
});
