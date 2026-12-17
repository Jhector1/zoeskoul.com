import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canonicalShopifyOAuthRequestUrl,
  completeShopifyOAuthFlow,
  shopifyOAuthCallbackUri,
  startShopifyOAuthFlow,
  trustedShopifyOAuthOrigin,
} from "./shopifyOAuthRouteFlow";

import {getShopifyCommerceAccessScopes} from "@zoeskoul/build-imports";
import {openConnectorCredential} from "../integrations/connectorInstallationEnvelope";
const ownerId = "owner_123";
const appId = "app_id";
const key = Buffer.alloc(32,7);
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
const project = "project_123";
const storeId = "store_123";
const shop = "demo.myshopify.com";
const secret = "shopify_test_app_secret";
const origin = "https://build.example.com";
const redirectUri = shopifyOAuthCallbackUri({
  zoebuildOrigin: origin,
});

function fakeDatabase() {
  vi.stubEnv("ZOEBUILD_SECRET_MASTER_KEY_B64",key.toString("base64"));
  const states = new Map<string, any>();
  const installs: any[] = [], bindings: any[] = [];
  let oldConnections=0;
  let connection:any=null;
  function matches(row:any,where:any):boolean {
    return Object.entries(where).every(([k,v]:[string,any])=>{
      if(v&&typeof v==="object"&&!(v instanceof Date)){
        if("gt" in v)return row[k]>v.gt;
        if("equals" in v)return JSON.stringify(row[k])===JSON.stringify(v.equals);
        if("in" in v)return v.in.includes(row[k]);
        if("hasEvery" in v)return v.hasEvery.every((x:string)=>row[k].includes(x));
        return !!row[k]&&matches(row[k],v);
      }return row[k]===v;
    });
  }
  const db:any={
    $transaction:async(fn:any)=>fn(db),
    $queryRaw:vi.fn(async(_sql:TemplateStringsArray,p:string,o:string)=>p===project&&o===ownerId?[{id:project}]:[]),
    commerceProviderOAuthState:{
      create:vi.fn(async({data}:any)=>{states.set(data.stateHash,{...data,consumedAt:null});return data;}),
      findUnique:vi.fn(async({where}:any)=>states.get(where.stateHash)??null),
      updateMany:vi.fn(async({where,data}:any)=>{const row=states.get(where.stateHash);if(!row||!matches(row,where))return {count:0};Object.assign(row,data);return {count:1};}),
      deleteMany:vi.fn(async({where}:any)=>({count:Number(states.delete(where.stateHash))})),
    },
    connectorInstallation:{
      findFirst:vi.fn(async({where}:any)=>installs.find(r=>matches(r,where))??null),
      create:vi.fn(async({data}:any)=>{const row={credentialRevision:0,capabilities:[],credentialEnvelope:null,...data};installs.push(row);return row;}),
      updateMany:vi.fn(async({where,data}:any)=>{const rows=installs.filter(r=>matches(r,where));for(const row of rows)for(const [k,v] of Object.entries(data) as [string,any][])row[k]=v&&typeof v==="object"&&"increment" in v?row[k]+v.increment:v;return {count:rows.length};}),
    },
    connectorProjectBinding:{
      findUnique:vi.fn(async({where}:any)=>bindings.find(r=>matches(r,where.buildProjectId_connectorId_environment))??null),
      create:vi.fn(async({data}:any)=>{const row={id:"binding_123",...data};bindings.push(row);return row;}),
    },
    commerceStore:{findUnique:vi.fn(async()=>({id:storeId,status:"draft"}))},
    commerceProviderConnection:{
      count:vi.fn(async()=>oldConnections),
      findUnique:vi.fn(async()=>connection),
      upsert:vi.fn(async({create,update}:any)=>{connection=connection?{...connection,...update}:{id:"connection_123",...create};return connection;}),
    },
  };
  return {db,states,installs,bindings,get connection(){return connection;},setOldConnections(n:number){oldConnections=n;}};
}

function signedCallback(state: string, code = "verified_oauth_code") {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const pairs: [string, string][] = [
    ["code", code], ["shop", shop], ["state", state], ["timestamp", timestamp],
  ];
  const signature = createHmac("sha256", secret)
    .update(pairs.sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`).join("&"))
    .digest("hex");
  const url = new URL(redirectUri);
  for (const [key, value] of pairs) url.searchParams.set(key, value);
  url.searchParams.set("hmac", signature);
  return url.toString();
}

const scope = { buildProjectId: project, ownerId, storeId, shopHostname: shop,
  environment: "test" as const, redirectUri };

const tokens = () => ({
  access_token: "access_example_not_real",
  refresh_token: "refresh_example_not_real",
  scope: getShopifyCommerceAccessScopes().join(","),
  expires_in: 3600,
  refresh_token_expires_in: 7776000,
});

describe("Shopify OAuth route composition", () => {
  it("constructs an exact HTTPS callback independent of request Host headers", () => {
    expect(redirectUri).toBe(
      "https://build.example.com/api/build/commerce/providers/shopify/oauth/callback",
    );
    expect(() => trustedShopifyOAuthOrigin("http://build.example.com/")).toThrow();
    expect(() => trustedShopifyOAuthOrigin("https://build.example.com.evil.test/")).not.toThrow();
    expect(() => trustedShopifyOAuthOrigin("https://build.example.com/path")).toThrow();
    expect(shopifyOAuthCallbackUri({ zoebuildOrigin: origin })).toBe(redirectUri);
  });

  it("reconstructs the configured editor URL from trusted HTTPS ingress only",()=>{
    const headers={host:"build.example.com","x-forwarded-proto":"https","x-forwarded-host":"build.example.com"};
    const internal="http://127.0.0.1:3004/api/build/commerce/providers/shopify/oauth/callback?state=a%2Fb&hmac=abc";
    expect(canonicalShopifyOAuthRequestUrl(new Request(internal,{headers}),origin).href).toBe(origin+"/api/build/commerce/providers/shopify/oauth/callback?state=a%2Fb&hmac=abc");
    for(const bad of [{...headers,host:"evil.example"},{...headers,"x-forwarded-host":"evil.example"},{...headers,"x-forwarded-proto":"http"}])expect(()=>canonicalShopifyOAuthRequestUrl(new Request(internal,{headers:bad}),origin)).toThrow();
  });

  it("generates a stored nonce, a Shopify-only redirect, and a browser binding", async () => {
    const f = fakeDatabase();
    const result = await startShopifyOAuthFlow({
      client: f.db, scope,
      clientId: "app_id", clientSecret: secret,
    });
    const url = new URL(result.authorizationUrl);
    expect(url.hostname).toBe(shop);
    expect(url.pathname).toBe("/admin/oauth/authorize");
    expect(url.searchParams.get("redirect_uri")).toBe(redirectUri);
    expect(url.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.browserBinding).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(f.db.commerceProviderOAuthState.create).toHaveBeenCalledOnce();
    expect(f.installs).toHaveLength(0);
    expect([...f.states.values()][0]).toMatchObject({ownerId,applicationId:appId,requestedScopes:getShopifyCommerceAccessScopes()});
  });

  it("exchanges only after a valid HMAC and one-time state consume, then encrypts credentials", async () => {
    const f = fakeDatabase();
    const started = await startShopifyOAuthFlow({
      client: f.db, scope,
      clientId: "app_id", clientSecret: secret,
    });
    const state = new URL(started.authorizationUrl).searchParams.get("state")!;
    const stages: string[] = [];
    const shopId="gid://shopify/Shop/42";
    const fetchMock=vi.fn(async (url:RequestInfo|URL,init?:RequestInit)=>{
      const target=new URL(String(url));
      expect(target.hostname).toBe(shop);
      expect([...f.states.values()][0].consumedAt).toBeInstanceOf(Date);
      expect(f.installs[0].status).toBe("authorizing");
      if(target.pathname.endsWith("/oauth/access_token"))return Response.json(tokens());
      const body=JSON.parse(String(init?.body));
      if(body.query.includes("ZoeBuildSharedShopIdentity"))return Response.json({data:{shop:{id:shopId,myshopifyDomain:shop}}});
      if(body.query.includes("ZoeBuildSharedStorefrontToken"))return Response.json({data:{storefrontAccessTokenCreate:{userErrors:[],storefrontAccessToken:{accessToken:"storefront_fixture",accessScopes:getShopifyCommerceAccessScopes().map(handle=>({handle}))}}}});
      if(body.query.includes("ZoeBuildSharedStorefrontIdentity"))return Response.json({data:{shop:{id:shopId}}});
      throw Error("Unexpected provider request");
    });
    vi.stubGlobal("fetch",fetchMock);
    try {
      await expect(completeShopifyOAuthFlow({
        client: f.db,
        buildProjectId: project, ownerId, storeId, environment: "test", redirectUri,
        browserBinding: started.browserBinding, callbackUrl: signedCallback(state),
        onStage: (stage) => stages.push(stage),
        clientId: "app_id", clientSecret: secret,
      })).resolves.toEqual({ provider: "shopify", environment: "test", status: "active" });
      expect(stages).toEqual(["flow-input","flow-state","environment-before-exchange","signature-and-binding","token-exchange","credential-storage"]);
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(f.db.commerceProviderConnection.upsert).toHaveBeenCalledOnce();
      expect(f.installs).toHaveLength(1);
      const installation=f.installs[0];
      expect(installation).toMatchObject({ownerId,applicationId:appId,status:"active",credentialRevision:1,externalResourceId:shop});
      expect(JSON.stringify(installation)).not.toContain("access_example_not_real");
      const identity={id:installation.id,ownerId,connectorId:"shopify",applicationId:appId,externalResourceId:shop,environment:"test" as const};
      expect(openConnectorCredential(key,identity,1,installation.credentialEnvelope)).toMatchObject({shopId,hostname:shop,admin:{accessToken:"access_example_not_real"},storefrontToken:"storefront_fixture"});
      expect(f.bindings).toHaveLength(1);
      expect(f.connection).toMatchObject({externalAccountRef:f.bindings[0].id,status:"active"});
      expect(JSON.stringify([...f.states.values()])).not.toContain("access_example_not_real");

      await expect(completeShopifyOAuthFlow({
        client: f.db,
        buildProjectId: project, ownerId, storeId, environment: "test", redirectUri,
        browserBinding: started.browserBinding, callbackUrl: signedCallback(state),
        clientId: "app_id", clientSecret: secret,
      })).rejects.toThrow();
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally { vi.unstubAllGlobals(); }
  });

  it("rejects tampered callback signatures without consuming state or contacting Shopify", async () => {
    const f = fakeDatabase();
    const started = await startShopifyOAuthFlow({
      client: f.db, scope, clientId: "app_id", clientSecret: secret,
    });
    const state = new URL(started.authorizationUrl).searchParams.get("state")!;
    const callbackUrl = signedCallback(state).replace("verified_oauth_code", "attacker_code");
    await expect(completeShopifyOAuthFlow({
      client: f.db,
      buildProjectId: project, ownerId, storeId, environment: "test", redirectUri,
      browserBinding: started.browserBinding, callbackUrl,
      clientId: "app_id", clientSecret: secret,
    })).rejects.toThrow();
    expect(f.db.commerceProviderOAuthState.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a callback for a different environment before consuming state", async () => {
    const f = fakeDatabase();
    const started = await startShopifyOAuthFlow({
      client: f.db, scope, clientId: "app_id", clientSecret: secret,
    });
    const state = new URL(started.authorizationUrl).searchParams.get("state")!;
    await expect(completeShopifyOAuthFlow({
      client: f.db,
      buildProjectId: project, ownerId, storeId, environment: "live", redirectUri,
      browserBinding: started.browserBinding, callbackUrl: signedCallback(state),
      clientId: "app_id", clientSecret: secret,
    })).rejects.toThrow();
    expect(f.db.commerceProviderOAuthState.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a shared installation reserved for the opposite environment before token exchange",async()=>{
    const f=fakeDatabase();
    f.installs.push({id:"other",ownerId,connectorId:"shopify",applicationId:appId,externalResourceId:shop,environment:"live",status:"active",operationId:null,credentialRevision:1});
    const started=await startShopifyOAuthFlow({client:f.db,scope,clientId:appId,clientSecret:secret});
    const state=new URL(started.authorizationUrl).searchParams.get("state")!;
    const fetchMock=vi.fn();vi.stubGlobal("fetch",fetchMock);
    await expect(completeShopifyOAuthFlow({client:f.db,buildProjectId:project,ownerId,storeId,environment:"test",redirectUri,browserBinding:started.browserBinding,callbackUrl:signedCallback(state),clientId:appId,clientSecret:secret})).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();expect(f.bindings).toHaveLength(0);
  });
  it("blocks a remaining project-vault credential before token exchange",async()=>{
    const f=fakeDatabase();f.setOldConnections(1);
    const started=await startShopifyOAuthFlow({client:f.db,scope,clientId:appId,clientSecret:secret});
    const state=new URL(started.authorizationUrl).searchParams.get("state")!;
    const fetchMock=vi.fn();vi.stubGlobal("fetch",fetchMock);
    await expect(completeShopifyOAuthFlow({client:f.db,buildProjectId:project,ownerId,storeId,environment:"test",redirectUri,browserBinding:started.browserBinding,callbackUrl:signedCallback(state),clientId:appId,clientSecret:secret})).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();expect(f.installs).toHaveLength(0);
  });
  it("rejects a different owner, application or browser before consuming state",async()=>{
    const f=fakeDatabase();const started=await startShopifyOAuthFlow({client:f.db,scope,clientId:appId,clientSecret:secret});
    const state=new URL(started.authorizationUrl).searchParams.get("state")!;
    const input={client:f.db,buildProjectId:project,ownerId,storeId,environment:"test" as const,redirectUri,browserBinding:started.browserBinding,callbackUrl:signedCallback(state),clientId:appId,clientSecret:secret};
    const fetchMock=vi.fn();vi.stubGlobal("fetch",fetchMock);
    for(const bad of [{ownerId:"different"},{clientId:"different"},{browserBinding:"x".repeat(43)}])await expect(completeShopifyOAuthFlow({...input,...bad})).rejects.toThrow();
    expect(f.db.commerceProviderOAuthState.updateMany).toHaveBeenCalledOnce();expect([...f.states.values()][0].consumedAt).toBe(null);expect(fetchMock).not.toHaveBeenCalled();
  });
});
