import {readFileSync} from "node:fs";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {NextRequest} from "next/server";
import {encode} from "next-auth/jwt";
import {accountsStagingOrigins as stage, ACCOUNTS_LOGOUT_PATH, LOGOUT_COMPLETE_PATH} from "@zoeskoul/app-config/accounts";
import {beginLogout, completionCookie, consumeLogout, logoutBinding, providerLogout} from "@zoeskoul/platform-server/auth/globalLogout";
import {exchangeOpaque} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {GET, POST} from "../app/api/auth/central/logout/route";
import {GET as complete} from "../app/api/auth/central/logout/complete/route";

const m = vi.hoisted(() => ({
  get:vi.fn(),eval:vi.fn(), updateMany:vi.fn(),query: vi.fn(), signOut: vi.fn(), rotate: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(),
  set: vi.fn(), getdel: vi.fn(), smembers: vi.fn(), del: vi.fn(), srem: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("./centralAuth", () => ({centralAuth: async () => ({signOut: m.signOut})}));
vi.mock("@zoeskoul/platform-server/auth/handoffRedis", () => ({getBuildHandoffRedisReady: async () => m}));
vi.mock("@zoeskoul/platform-server/prisma", () => ({prisma: {
  $queryRaw: m.query,
  zoeBuildGenerationAccountAuthority: {updateMany: m.rotate, findUnique: m.findUnique},
  zoeBuildGenerationSessionAuthority: {findMany: m.findMany,updateMany:m.updateMany},
}}));
const prod = {website:"https://zoeskoul.com", accounts:"https://accounts.zoeskoul.com"};
const secret = "a".repeat(40);
const epoch = "12345678-1234-4234-8234-123456789012";
const identity = {userId:"owner", provider:"keycloak" as const, keycloakIdToken:"original-secret-hint",
  authority:{epoch,browser:"b".repeat(64), expiresAt:Date.now() + 600000}};
const destination = {product:"builder" as const, locale:"ht"};
const records = new Map<string,string>();
const issuer = "https://id.zoeskoul.com/realms/test";
let current: string;
beforeEach(() => {
  records.clear();
  vi.resetAllMocks();
  current = epoch;
  let active=true;
  const lease = JSON.stringify([identity.userId,epoch,identity.authority.expiresAt]);
  m.get.mockImplementation(()=>active?lease:null);
  m.eval.mockImplementation((_lua,_n,_key,_index,expected)=>{
    if(!active || expected!==lease)return null;
    active=false;
    return ["e".repeat(64)];
  });
  for (const [name,value] of Object.entries({
    NODE_ENV:"production", VERCEL_ENV:"", AUTH_URL:prod.accounts, NEXTAUTH_URL:"", AUTH_SECRET:secret,
    ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"true", ZOESKOUL_ACCOUNTS_CENTRAL_DEV:"false",
    ZOESKOUL_ACCOUNTS_CENTRAL_STAGING:"false", ZOESKOUL_ACCOUNTS_ENTRY_ENABLED:"true",
    ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY:"reauthenticate", ZOESKOUL_ACCOUNTS_ORIGIN:prod.accounts,
    ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN:prod.website, KEYCLOAK_ISSUER:issuer, KEYCLOAK_CLIENT_ID:"accounts",
  })) vi.stubEnv(name,value);
  m.set.mockImplementation((key, value) => {records.set(key,value); return "OK";});
  m.getdel.mockImplementation(key => {const value = records.get(key); records.delete(key); return value;});
  m.findUnique.mockImplementation(() => ({epoch: current}));
  m.rotate.mockImplementation(({where, data}) => {
    if (where.userId !== identity.userId || where.epoch !== current) return {count:0};
    current = data.epoch;
    return {count:1};
  });
  m.smembers.mockResolvedValue([]);
});
afterEach(() => {vi.unstubAllEnvs(); vi.useRealTimers();});
async function request(ticket:string, changes = {}, post = false) {
  const salt = "__Secure-authjs.session-token";
  const token = await encode({secret, salt, token: {uid:identity.userId, accounts_audience:"accounts",
    accounts_authority:identity.authority, provider:identity.provider, kc_id_token:identity.keycloakIdToken, ...changes}});
  const query = post ? "locale=fr&postLogoutRedirect=https://evil.example&id_token_hint=evil" : "ticket="+ticket;
  return new NextRequest(prod.accounts + ACCOUNTS_LOGOUT_PATH + "?" + query, {method:post?"POST":"GET",
    headers:{host:"accounts.zoeskoul.com", cookie:salt+"="+token, origin:post?prod.accounts:"null",
      "sec-fetch-site":post?"same-origin":"cross-site"}});
}
const start = () => beginLogout(prod,destination,identity.userId,epoch,logoutBinding(identity),identity.authority);
const callback = (state:string, browser:string) => new NextRequest(prod.accounts + LOGOUT_COMPLETE_PATH + "?state=" + state,
  {headers:{host:"accounts.zoeskoul.com", cookie:completionCookie(prod)+"="+browser}});

it.each(["builder","website"] as const)("finishes %s logout from the original encrypted cookie after revocation", async product => {
  const ticket = await beginLogout(prod,{product,locale:"ht"},identity.userId,epoch,logoutBinding(identity),identity.authority);
  expect(current).toBe(epoch);
  expect(m.rotate).not.toHaveBeenCalled();
  expect(JSON.stringify([...records])).not.toContain(identity.keycloakIdToken);
  expect(m.set).toHaveBeenCalledWith(expect.not.stringContaining(ticket!),expect.any(String),"EX",60,"NX");
  const r = await GET(await request(ticket!));
  expect(r.status).toBe(303);
  expect(m.signOut).toHaveBeenCalledOnce();
  const url = new URL(r.headers.get("location")!);
  expect(url.origin + url.pathname).toBe(issuer+"/protocol/openid-connect/logout");
  expect(url.searchParams.get("id_token_hint")).toBe(identity.keycloakIdToken);
  expect(url.searchParams.get("client_id")).toBe("accounts");
  expect(url.searchParams.get("post_logout_redirect_uri")).toBe(prod.accounts + LOGOUT_COMPLETE_PATH);
  expect(r.headers.get("cache-control")).toBe("no-store");
  expect(r.headers.get("referrer-policy")).toBe("no-referrer");
  const browser = r.headers.get("set-cookie")!.match(/zoe-logout-completion=([\w-]+)/)![1]!;
  expect(r.headers.get("set-cookie")).toContain("HttpOnly");
  const state = url.searchParams.get("state")!;
  const done = await complete(callback(state, browser));
  expect(done.headers.get("location")).toBe(product==="builder"?"https://build.zoeskoul.com/?locale=ht":prod.website+"/ht");
  expect((await complete(callback(state,browser))).status).toBe(403);
  expect((await GET(await request(ticket!))).status).toBe(403);
  expect(m.eval).toHaveBeenCalledOnce();
  expect(m.signOut).toHaveBeenCalledOnce();
});
it("binds completion to a host cookie and refuses injected destinations", async () => {
  const {url, browser} = await providerLogout(prod,identity,destination);
  const state = url.searchParams.get("state")!;
  expect((await complete(callback(state+"&returnTo=https://evil.test",browser!))).status).toBe(403);
  expect((await complete(callback(state,exchangeOpaque()))).status).toBe(403);
  expect((await complete(callback(state,browser!))).status).toBe(403);
});
it("uses the original provider and a fixed callback for direct same-origin Accounts logout", async () => {
  const r = await POST(await request("",{},true));
  expect(r.status).toBe(303);
  const url = new URL(r.headers.get("location")!);
  expect(url.searchParams.get("id_token_hint")).toBe(identity.keycloakIdToken);
  expect(url.searchParams.get("post_logout_redirect_uri")).toBe(prod.accounts+LOGOUT_COMPLETE_PATH);
  expect(m.eval.mock.invocationCallOrder[0]!).toBeLessThan(m.signOut.mock.invocationCallOrder[0]!);
});
it.each([{uid:"other"}, {accounts_audience:"website"}, {accounts_authority:{epoch,expiresAt:Date.now()-100}},
  {accounts_authority:{epoch,expiresAt:Date.now()+300000}}, {kc_id_token:"new-login"},
  {accounts_authority:{...identity.authority,epoch:"12345678-1234-4234-8234-123456789013"}}])("rejects a different or expired session %j", async changes => {
  const ticket = await start();
  expect((await GET(await request(ticket!,changes))).status).toBe(403);
  expect(m.signOut).not.toHaveBeenCalled();
  expect(m.eval).toHaveBeenCalledOnce();
});
it("rejects arbitrary GET, duplicate and expired tickets", async () => {
  const ticket = await start();
  for (const t of ["",exchangeOpaque(),ticket+"&ticket="+ticket]) expect((await GET(await request(t))).status).toBe(403);
  vi.useFakeTimers(); vi.setSystemTime(Date.now()+61000);
  expect((await GET(await request(ticket!))).status).toBe(403);
  expect(m.signOut).not.toHaveBeenCalled();
});
it("fences concurrent requests and never deletes fresh Redis sessions", async () => {
  m.smembers.mockResolvedValue(["old","new"]);
  m.findMany.mockResolvedValue([{sessionHash:"old"}]);
  const tickets = await Promise.all([start(),start()]);
  expect(tickets.filter(Boolean)).toHaveLength(1);
  expect(m.updateMany).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({where:{userId:"owner",epoch,sessionHash:{in:["e".repeat(64)]},revokedAt:null}}));
  expect(m.rotate).not.toHaveBeenCalled();
  const newer = current;
  expect(await start()).toBeNull();
  expect(current).toBe(newer);
});
it("fails closed on allocation failure, authority failure and provider misconfiguration", async () => {
  m.set.mockResolvedValueOnce(null);
  await expect(start()).rejects.toThrow();
  expect(m.rotate).not.toHaveBeenCalled();
  m.eval.mockRejectedValueOnce(Error("DB_DOWN"));
  await expect(start()).rejects.toThrow();
  const ticket = await start();
  vi.stubEnv("KEYCLOAK_ISSUER","");
  const response = await GET(await request(ticket!));
  expect(response.status).toBe(503);
  expect(response.headers.has("location")).toBe(false);
  expect(m.signOut).toHaveBeenCalledOnce();
});
it("isolates staging state, provider and callbacks from production", async () => {
  const ticket = await start();
  expect(await consumeLogout(stage,"logout",ticket!,logoutBinding(identity))).toBeNull();
  await expect(providerLogout(stage,identity,destination)).rejects.toThrow();
  vi.stubEnv("KEYCLOAK_ISSUER",stage.issuer);
  await expect(providerLogout(prod,identity,destination)).rejects.toThrow();
  const {url,browser} = await providerLogout(stage,identity,destination);
  expect(url.searchParams.get("post_logout_redirect_uri")).toBe(stage.accounts+LOGOUT_COMPLETE_PATH);
  expect(url.origin).toBe(stage.website);
  expect(browser).toBeTruthy();
});
it("does not start Keycloak for Google and ignores a malicious locale", async () => {
  const google = {...identity, provider:"google" as const, keycloakIdToken:undefined};
  const ticket = await beginLogout(prod,{product:"website",locale:"//evil.example"},google.userId,epoch,logoutBinding(google),google.authority);
  const r = await GET(await request(ticket!,{provider:"google"}));
  expect(r.headers.get("location")).toBe(prod.website+"/en");
  expect(m.signOut).toHaveBeenCalledOnce();
});
it("does not restore the revoked browser when durable cleanup fails", async () => {
  m.updateMany.mockRejectedValueOnce(Error("unavailable"));
  await expect(start()).rejects.toThrow();
  expect(current).toBe(epoch);
  expect(m.rotate).not.toHaveBeenCalled();
  expect(await start()).toBeNull();
});
it("refuses a valid ticket without an Accounts browser session", async () => {
  const ticket = await start();
  const req = new NextRequest(prod.accounts+ACCOUNTS_LOGOUT_PATH+"?ticket="+ticket,{headers:{host:"accounts.zoeskoul.com"}});
  expect((await GET(req)).status).toBe(403);
  expect(m.signOut).not.toHaveBeenCalled();
});

it.each([["production",prod],["staging",stage]] as const)("pins the exact %s client callback only", (env,config) => {
  const file = new URL(`../../../../zoe-infra/hosts/web/keycloak-logout.${env}.json`,import.meta.url);
  expect(JSON.parse(readFileSync(file,"utf8"))).toEqual({
    attributes:{"post.logout.redirect.uris":config.accounts+LOGOUT_COMPLETE_PATH},
  });
});

it("finishes staging Builder logout through the trusted HTTPS bind address", async () => {
  const systemId = "7723978081845264423";
  for (const [name,value] of Object.entries({
    AUTH_URL:stage.accounts, KEYCLOAK_ISSUER:stage.issuer, ZOESKOUL_ACCOUNTS_STAGING_DB_SYSTEM_ID:systemId,
    ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"false", ZOESKOUL_ACCOUNTS_CENTRAL_STAGING:"true",
    ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN:stage.website, ZOESKOUL_ACCOUNTS_ORIGIN:stage.accounts,
    ZOESKOUL_GOOGLE_CLIENT_ID:"", ZOESKOUL_GOOGLE_CLIENT_SECRET:"",
    DATABASE_URL:"postgresql://zoeskoul_app:fixture@zoeskoul-postgres17:5432/zoeskoul?schema=public",
    ZOESKOUL_BUILD_HANDOFF_REDIS_URL:"redis://:fixture@zoebuild-handoff-redis:6379/0",
  })) vi.stubEnv(name,value);
  m.query.mockResolvedValue([{systemId,database:"zoeskoul",schema:"public",role:"zoeskoul_app",port:5432,replica:false}]);
  const ticket = await beginLogout(stage,destination,identity.userId,epoch,logoutBinding(identity),identity.authority);
  const {headers} = await request(ticket!);
  headers.set("host","accounts.zoeskoul.test");
  headers.set("x-forwarded-host","accounts.zoeskoul.test");
  headers.set("x-forwarded-proto","https");
  headers.set("x-forwarded-port","443");
  const bind = "https://0.0.0.0:3005";
  const r = await GET(new NextRequest(bind+ACCOUNTS_LOGOUT_PATH+"?ticket="+ticket,{headers}));
  expect(r.status).toBe(303);
  const url = new URL(r.headers.get("location")!);
  expect(url.searchParams.get("post_logout_redirect_uri")).toBe(stage.accounts+LOGOUT_COMPLETE_PATH);
  const cookie = r.headers.get("set-cookie")!.match(/__Host-zoe-logout-completion=[\w-]+/)![0];
  headers.set("cookie",cookie);
  const target = bind+LOGOUT_COMPLETE_PATH+"?state="+url.searchParams.get("state");
  headers.set("x-forwarded-port","3005");
  expect((await complete(new NextRequest(target,{headers}))).status).toBe(404);
  headers.set("x-forwarded-port","443");
  const done = await complete(new NextRequest(target,{headers}));
  expect(done.headers.get("location")).toBe(stage.builder+"/?locale=ht");
});
