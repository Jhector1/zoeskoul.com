import {createHash,randomBytes} from "node:crypto";
import {mailApplication} from "@zoeskoul/app-config/mail-application";
import {contactEmail} from "@zoeskoul/platform-server/mail/contracts";
import {oauthHosts,oauthProvider,selfService,type OAuthProvider} from "./providerPolicy";
import type {Actor} from "./store";
import {seal,open} from "./vault";
import {endpoint} from "./network";
import {request} from "node:https";

const microsoft="https://login.microsoftonline.com/common/oauth2/v2.0/";
const services={
  google:{auth:"https://accounts.google.com/o/oauth2/v2/auth",token:"https://oauth2.googleapis.com/token",scope:"https://mail.google.com/"},
  microsoft:{auth:microsoft+"authorize",token:microsoft+"token",scope:"offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send"}
};
const random=()=>randomBytes(32).toString("hex");
const valid=(s:unknown):s is string=>typeof s==="string" && /^[0-9a-f]{64}$/.test(s);
export const callback=mailApplication.productionOrigin+"/api/mail/oauth";
function client(p:OAuthProvider){
  const name="ZOEMAIL_"+p.toUpperCase();
  const id=process.env[name+"_CLIENT_ID"],secret=process.env[name+"_CLIENT_SECRET"];
  if(!selfService() || !id || !secret)throw Error("OAUTH_UNAVAILABLE");
  return {client_id:id,client_secret:secret};
}
export function authorization(p:OAuthProvider,email:string,state:string,verifier:string){
  const url=new URL(services[p].auth);
  url.search=new URLSearchParams({client_id:client(p).client_id,redirect_uri:callback,response_type:"code",
    scope:services[p].scope,login_hint:email,state,code_challenge_method:"S256",
    code_challenge:createHash("sha256").update(verifier).digest("base64url"),
    ...(p==="google"?{access_type:"offline",prompt:"consent"}:{prompt:"select_account"})}).toString();
  return url.href;
}
async function redis(){ return (await import("@zoeskoul/platform-server/auth/handoffRedis")).getBuildHandoffRedisReady(); }
const prefix="zoemail:oauth:v2:";
function binding(actor:Actor,state:string,p:OAuthProvider,email:string){
  const {authority,userId}=actor.identity;
  return {tenantId:actor.tenantId,id:state+":"+p+":"+authority.browser+":"+authority.epoch,userId,email,...oauthHosts[p]};
}
export async function begin(actor:Actor,provider:unknown,value:unknown){
  if(!oauthProvider(provider)||!actor.identity.authority.browser)throw Error("MAIL_DENIED");
  const email=contactEmail(value),state=random(),verifier=random();
  const url=authorization(provider,email,state,verifier);
  const encrypted=seal(binding(actor,state,provider,email),verifier);
  if(!await (await redis()).set(prefix+state,encrypted,"EX",300,"NX"))throw Error("BUSY");
  return {url,state};
}
// The callback releases only a short-lived opaque ticket to its opener.
export async function stageCode(state:string,code:string){
  if(!valid(state)||!code||code.length>8192||/[\r\n]/.test(code))throw Error();
  const store=await redis(),ticket=random();
  // One callback per state, with no unbounded fan-out of tickets.
  const key=prefix+state;
  if(await store.eval(`
    if redis.call('EXISTS',KEYS[1]) == 0 then return 0 end
    if not redis.call('SET',KEYS[2],ARGV[1],'EX',60,'NX') then return 0 end
    redis.call('EXPIRE',KEYS[1],60)
    redis.call('SET',KEYS[3],ARGV[2],'EX',60)
    return 1`,3,key,key+":ticket",key+":code",ticket,code)!==1)throw Error("MAIL_DENIED");
  return ticket;
}
export async function redeem(actor:Actor,input:Record<string,unknown>){
  const {provider,state,ticket}=input;
  if(!oauthProvider(provider)||!valid(state)||!valid(ticket))throw Error("MAIL_DENIED");
  const email=contactEmail(input.email),store=await redis();
  const key=prefix+state;
  const pair=await store.eval(`
    if redis.call('GET',KEYS[2]) ~= ARGV[1] then return nil end
    local values=redis.call('MGET',KEYS[1],KEYS[3])
    redis.call('DEL',KEYS[1],KEYS[2],KEYS[3])
    return values`,3,key,key+":ticket",key+":code",ticket);
  if(!Array.isArray(pair)||!pair[0]||!pair[1])throw Error("MAIL_DENIED");
  const [encrypted,code]=pair;
  const verifier=open(binding(actor,state,provider,email),encrypted);
  return exchange(provider,{grant_type:"authorization_code",code,code_verifier:verifier,redirect_uri:callback});
}

type Tokens={access:string;refresh:string;until:number};
export function parseTokens(data:Record<string,unknown>,previous?:string):Tokens{
  const access=data.access_token,refresh=data.refresh_token??previous,seconds=data.expires_in;
  if(typeof access!=="string"||typeof refresh!=="string"||![access,refresh].every(v=>v.length>0 && v.length<=16384&&!/[\0\r\n]/.test(v))||
    typeof seconds!=="number" || !Number.isSafeInteger(seconds)||seconds<120||seconds>86400)throw Error("AUTHENTICATION_FAILED");
  return {access,refresh,until:Date.now()+seconds*1000};
}
async function exchange(p:OAuthProvider,grant:Record<string,string>){
  const url=new URL(services[p].token);
  const target=await endpoint(url.hostname,443);
  const body=new URLSearchParams({...client(p),...grant}).toString();
  const data=await new Promise<Record<string,unknown>>((resolve,reject)=>{
    const req=request({hostname:target.host,port:443,...target.tls,path:url.pathname,method:"POST",
      signal:AbortSignal.timeout(12000),agent:false,headers:{Host:url.hostname,"Content-Type":"application/x-www-form-urlencoded","Content-Length":Buffer.byteLength(body)}},res=>{
      let raw="";
      res.setEncoding("utf8");
      res.on("error",reject);
      res.on("data",chunk=>{raw+=chunk;if(raw.length>65536)res.destroy(Error("TOO_LARGE"));});
      res.on("end",()=>{
        if(res.statusCode!==200)return reject(Error(res.statusCode===400?"AUTHENTICATION_FAILED":"PROVIDER_UNAVAILABLE"));
        try{resolve(JSON.parse(raw));}catch{reject(Error("PROVIDER_UNAVAILABLE"));}
      });
    });
    req.on("error",reject);
    req.end(body);
  });
  return JSON.stringify(parseTokens(data,grant.refresh_token));
}
export async function renew(p:OAuthProvider,raw:string){
  const tokens=JSON.parse(raw) as Tokens;
  if(tokens.until>Date.now()+120000)return raw;
  return exchange(p,{grant_type:"refresh_token",refresh_token:tokens.refresh});
}
