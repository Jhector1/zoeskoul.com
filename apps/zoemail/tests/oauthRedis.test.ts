import {createHash, randomBytes} from "node:crypto";
import {EventEmitter} from "node:events";
import {afterEach, expect, it, vi} from "vitest";
import {begin, stageCode, redeem, renew} from "../src/oauth";
import {reviewedProvider} from "../src/providerPolicy";
import {open,seal} from "../src/vault";
import type {Actor} from "../src/store";

vi.mock("server-only",()=>({}));
const fixture=vi.hoisted(()=>({requests:[] as URLSearchParams[],status:200}));
vi.mock("../src/network",async original=>({
  ...await original<typeof import("../src/network")>(),
  endpoint:vi.fn(async(host:string)=>({host,tls:{}})),
}));
// No DNS or provider transport. Capture the exact grant body and simulate rotation.
vi.mock("node:https",()=>({
  request:(opts:{hostname:string},onReply:(reply:EventEmitter)=>void)=>{
    expect(["login.microsoftonline.com","oauth2.googleapis.com"]).toContain(opts.hostname);
    return Object.assign(new EventEmitter(),{end:(body:string)=>{
      fixture.requests.push(new URLSearchParams(body));
      const reply=Object.assign(new EventEmitter(),{statusCode:fixture.status,setEncoding:()=>{}});
      onReply(reply);
      reply.emit("data",JSON.stringify({access_token:"short",refresh_token:"new",expires_in:3600}));
      reply.emit("end");
    }});
  }
}));
afterEach(()=>{vi.unstubAllEnvs();fixture.requests.length=0;fixture.status=200;});
const email="owner@example.org";
const account={provider:"network-solutions",email,tenantId:"mail-fixture",imap:"imap.example.org",smtp:"smtp.example.org",port:587};
it("pins the Network Solutions pair and rotates the vault key without rebinding ciphertext",()=>{
  const env={...process.env,ZOEMAIL_BUSINESS:account.tenantId,ZOEMAIL_SELF_SERVICE:"1",ZOEMAIL_DIRECTORY_PEER:"1",ZOEMAIL_PROVIDER_CATALOG:JSON.stringify([account])};
  expect(reviewedProvider(account,env)).toBe(true);
  expect(reviewedProvider({...account,smtp:"other.example.org"},env)).toBe(false);
  const box={...account,id:"one",userId:"owner"};
  vi.stubEnv("ZOEMAIL_KEY_ID","old");vi.stubEnv("ZOEMAIL_KEY_old",randomBytes(32).toString("hex"));
  const old=seal(box,"fixture");
  vi.stubEnv("ZOEMAIL_KEY_ID","current");vi.stubEnv("ZOEMAIL_KEY_current",randomBytes(32).toString("hex"));
  const rotated=seal(box,open(box,old));
  vi.stubEnv("ZOEMAIL_KEY_old",undefined);
  expect(()=>open(box,old)).toThrow("KEY_UNAVAILABLE");
  expect(open(box,rotated)).toBe("fixture");
  expect(()=>open({...box,userId:"other"},rotated)).toThrow();
});
it.skipIf(!process.env.ZOEMAIL_SSO_FIXTURE).each(["google","microsoft"] as const)(
  "binds %s PKCE to one browser, rejects replay and rotates refresh grants with real Redis",async provider=>{
    expect(process.env.ZOESKOUL_BUILD_HANDOFF_REDIS_URL).toBe("redis://127.0.0.1:55440/0");
    vi.stubEnv("ZOEMAIL_KEY_ID","test");vi.stubEnv("ZOEMAIL_KEY_test",randomBytes(32).toString("hex"));
    vi.stubEnv("ZOEMAIL_SELF_SERVICE","1");vi.stubEnv("ZOEMAIL_DIRECTORY_PEER","1");
    vi.stubEnv("ZOEMAIL_APPROVED_ACCOUNTS",undefined);
    for(const k of ["CLIENT_ID","CLIENT_SECRET"])vi.stubEnv("ZOEMAIL_"+provider.toUpperCase()+"_"+k,"synthetic");
    const actor:Actor={tenantId:account.tenantId,identity:{userId:"owner",authority:{
      epoch:"11111111-1111-4111-8111-111111111111",browser:"a".repeat(64),expiresAt:Date.now()+60000}}};
    const {url,state}=await begin(actor,provider,email);
    const [one,two]=await Promise.allSettled([stageCode(state,"once"),stageCode(state,"twice")]);
    const tickets=[one,two].flatMap(x=>x.status==="fulfilled"?[x.value]:[]);
    expect(tickets).toHaveLength(1);
    const input={provider,state,ticket:tickets[0],email};
    await expect(redeem(actor,{...input,ticket:"f".repeat(64)})).rejects.toThrow("MAIL_DENIED");
    const tokens=JSON.parse(await redeem(actor,input));
    const grant=fixture.requests[0];
    expect(createHash("sha256").update(grant.get("code_verifier")!).digest("base64url"))
      .toBe(new URL(url).searchParams.get("code_challenge"));
    expect(tokens.refresh).toBe("new");
    await expect(redeem(actor,input)).rejects.toThrow("MAIL_DENIED");
    const expired=JSON.stringify({...tokens,until:0,refresh:"prior"});
    expect(JSON.parse(await renew(provider,expired)).refresh).toBe("new");
    expect(fixture.requests[1].get("refresh_token")).toBe("prior");
    fixture.status=400;
    await expect(renew(provider,expired)).rejects.toThrow("AUTHENTICATION_FAILED");
    const other=await begin(actor,provider,email);
    const ticket=await stageCode(other.state,"foreign");
    await expect(redeem({...actor,tenantId:"mail-other"},{...input,state:other.state,ticket})).rejects.toThrow();
    expect(fixture.requests).toHaveLength(3);
  });
