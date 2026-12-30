import "server-only";
import {createHash, randomBytes, timingSafeEqual} from "node:crypto";
import {resolveAccountsEntry} from "@zoeskoul/app-config/accounts-entry";
import {isExchangeOpaque,type RedemptionFailure} from "@zoeskoul/platform-auth/accounts-exchange";
import type {AccountsSessionProof} from "@zoeskoul/platform-auth";
import {activeAccountsSessionProof} from "./accountsSessionProof";
import {accountsApplication, ACCOUNTS_START_PATH, accountsExchangeRequested, accountsProductionRequested, accountsStagingRequested, accountsStagingConfigured, accountsStagingOrigins, accountsStagingCallbackAllowed, WEB_EXCHANGE_PATH} from "@zoeskoul/app-config/accounts";
import { accountsProductionMailEnabled, accountsStagingMailEnabled, mailApplication } from "@zoeskoul/app-config/accounts";
import { signupProductOrigin } from "@zoeskoul/app-config/signup-product";
import {getProductionAppOrigin} from "@zoeskoul/app-config";
export {WEB_EXCHANGE_PATH,accountsExchangeRequested};

export {ACCOUNTS_START_PATH};
export const ACCOUNTS_ISSUE_PATH = "/api/auth/central/issue";
export {WEB_EXCHANGE_COOKIE,isExchangeOpaque,exchangeStateCookie} from "@zoeskoul/platform-auth/accounts-exchange";
export const ACCOUNTS_FLOW_SECONDS = 600;
export const ACCOUNTS_TICKET_SECONDS = 60;
export type AccountsProvider = "google" | "keycloak";
export type AccountsExchangeConfig = Readonly<{website: string; accounts: string}>;
export type AccountsFlow = Readonly<{website:string; accounts:string; callbackUrl:string; locale:string; provider:AccountsProvider; silent?:boolean; switchAccount?:boolean; stateHash:string; audience?:"zoemail"}>;
export type AccountsIdentity = Readonly<{userId:string; provider:AccountsProvider; keycloakIdToken?:string; authority:AccountsSessionProof}>;
export type AccountsTicket = AccountsFlow & AccountsIdentity & Readonly<{flowId:string}>;
export type AccountsExchangeRedis = Readonly<{
  set(key:string, value:string, mode:"EX", seconds:number, condition:"NX"):Promise<unknown>;
  get(key:string):Promise<string|null>;
  getdel(key:string):Promise<string|null>;
}>;

/** Exact transport policy for both the local pilot and future HTTPS deployment.
 * Validating production origins does NOT grant permission to activate OAuth. */
export function accountsExchangeEnvironment(config:AccountsExchangeConfig):"development"|"production"|"staging"|null {
  if(config.website==="http://localhost:3000" && config.accounts==="http://127.0.0.1:3005")return "development";
  if(config.website===accountsStagingOrigins.website && config.accounts===accountsStagingOrigins.accounts)return "staging";
  if(config.website===getProductionAppOrigin("website") && config.accounts===accountsApplication.productionOrigin)return "production";
  return null;
}
/** One origin decision shared by flow creation, redemption and return URL.
 * Production requires independent admission by both ends of the exchange. */
export function accountsMailExchangeOrigin(config:AccountsExchangeConfig):string|null {
  const environment=accountsExchangeEnvironment(config);
  const origin=environment==="development" ? mailApplication.localOrigin :
    environment==="staging" && accountsStagingMailEnabled() ? mailApplication.stagingOrigin :
    environment==="production" && accountsProductionMailEnabled() ? mailApplication.productionOrigin : null;
  return origin && signupProductOrigin("zoemail")===origin ? origin:null;
}
export function accountsExchangeCookieOptions(config:AccountsExchangeConfig) {
  const environment=accountsExchangeEnvironment(config);
  if(!environment)throw Error("ACCOUNTS_TRANSPORT_INVALID");
  return {httpOnly:true,sameSite:"lax" as const,secure:environment!=="development",path:WEB_EXCHANGE_PATH};
}
// Next merges Auth.js mutations into the route response. During this merge
// Max-Age=0 alone can be dropped. Preserve a past expiry on the same path.
export function expiredExchangeCookie(config:AccountsExchangeConfig) {
  return {...accountsExchangeCookieOptions(config),maxAge:0,expires:new Date(0)};
}
export function accountsTokenSecureCookie(config:AccountsExchangeConfig):boolean {
  return accountsExchangeCookieOptions(config).secure;
}
/** Production runtime contract only. The release controller still blocks live
 * activation; neither candidate Compose nor CI sets this opt-in. Legacy JWTs
 * cannot prove a current epoch, so reauthentication must be explicit. */
export function accountsExchangeConfig(env: Readonly<Record<string,string|undefined>> = process.env): AccountsExchangeConfig | null {
  if (!accountsExchangeRequested(env) || env.VERCEL_ENV === "preview") return null;
  const config={website:env.ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN??"",accounts:env.ZOESKOUL_ACCOUNTS_ORIGIN??""};
  if(accountsStagingRequested(env))return accountsStagingConfigured(env) && accountsExchangeEnvironment(config)==="staging" ? config:null;
  if(accountsProductionRequested(env)){
    return env.ZOESKOUL_ACCOUNTS_CENTRAL_PROD==="true" &&
      env.ZOESKOUL_ACCOUNTS_CENTRAL_DEV!=="true" &&
      env.ZOESKOUL_ACCOUNTS_ENTRY_ENABLED==="true" &&
      env.ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY==="reauthenticate" &&
      accountsExchangeEnvironment(config)==="production" ? config:null;
  }
  return accountsExchangeEnvironment(config)==="development" ? config : null;
}
/** Canonicalize the known Next.js HTTPS bind origin only after verifying
 * the exact configured browser-facing Host and ingress headers. Never infer
 * browser authority from forwarded-host alone. Both HTTPS deployments must
 * keep listeners private and overwrite forwarding headers at trusted ingress.
 * Production additionally requires explicit port 443 and no Forwarded header. */
export function accountsCanonicalRequestUrl(request:Request,config:AccountsExchangeConfig,audience:"website"|"accounts"|"zoemail"):URL|null {
  try {
    const environment=accountsExchangeEnvironment(config);
    if(!environment)return null;
    const mailOrigin=audience==="zoemail" ? accountsMailExchangeOrigin(config):null;
    if(audience==="zoemail" && (!mailOrigin || environment==="development"))return null;
    const expected=new URL(audience==="zoemail" ? mailOrigin! : config[audience]);
    const actual=new URL(request.url);
    if(actual.username || actual.password || actual.hash)return null;
    if((audience==="accounts" || environment!=="development") && request.headers.get("host")!==expected.host)return null;
    // Mail's HTTPS listener is private and always behind the reviewed TLS ingress.
    if(audience==="zoemail" && (request.headers.get("x-forwarded-host")!==expected.host ||
      request.headers.get("x-forwarded-proto")!=="https" || request.headers.get("x-forwarded-port")!=="443" ||
      request.headers.has("forwarded")))return null;
    if(actual.origin===expected.origin)return actual;
    if(environment==="development" && audience==="accounts") {
      const normalized=new URL(expected);
      normalized.hostname="localhost";
      if(actual.origin!==normalized.origin)return null;
    } else if(environment==="staging" || environment==="production") {
      // Next 16 may construct Request.url from its listen hostname and port,
      // even when Caddy preserves the exact external Host. Never accept an
      // arbitrary internal hostname, HTTP transport, or another app's port.
      const port=audience==="website"?"3000":audience==="zoemail"?"3006":String(accountsApplication.localPort);
      if(actual.protocol!=="https:" || actual.port!==port ||
        !["0.0.0.0","127.0.0.1","localhost","[::]","[::1]"].includes(actual.hostname) ||
        request.headers.get("x-forwarded-host")!==expected.host ||
        request.headers.get("x-forwarded-proto")!=="https")return null;
      const forwardedPort=request.headers.get("x-forwarded-port");
      if(environment==="production") {
        if(forwardedPort!=="443" || request.headers.has("forwarded"))return null;
      } else if(forwardedPort!==null && forwardedPort!=="443")return null;
    } else return null;
    // Mutate authority, not pathname resolution (including // paths).
    actual.hostname=expected.hostname;
    actual.port=expected.port;
    return actual.origin===expected.origin?actual:null;
  }catch{return null;}
}

export function accountsWebsiteRequestAllowed(request:Request,config:AccountsExchangeConfig):boolean {
  return accountsCanonicalRequestUrl(request,config,"website")!==null;
}
export function accountsAuthHostConfigured(config:AccountsExchangeConfig, host:"website"|"accounts", env:Readonly<Record<string,string|undefined>> = process.env):boolean {
  const secret = env.AUTH_SECRET ?? env.NEXTAUTH_SECRET;
  return !!accountsExchangeEnvironment(config) && !!secret && secret.length >= 32 && env.AUTH_URL === config[host] && (!env.NEXTAUTH_URL || env.NEXTAUTH_URL === config[host]);
}
export const exchangeOpaque = () => randomBytes(32).toString("base64url");
export const exchangeHash = (value:string) => createHash("sha256").update(value,"utf8").digest("hex");

const isHash = (value:unknown):value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export function isAccountsProvider(value:unknown):value is AccountsProvider {return value === "google" || value === "keycloak";}
function sameHash(a:string,b:string) {return isHash(a) && isHash(b) && timingSafeEqual(Buffer.from(a,"hex"),Buffer.from(b,"hex"));}
const flowKey = (flowId:string) => `zoeskoul:accounts-exchange:v1:flow:${exchangeHash(flowId)}`;
const ticketKey = (ticket:string) => `zoeskoul:accounts-exchange:v1:ticket:${exchangeHash(ticket)}`;
function record(raw:string|null):Record<string,unknown>|null {
  if (!raw || raw.length > 65536) return null;
  try {const v:unknown = JSON.parse(raw);return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string,unknown> : null;} catch {return null;}
}
function flowRecord(value:Record<string,unknown>|null, config:AccountsExchangeConfig):AccountsFlow|null {
  if (!value || value.website!==config.website || value.accounts!==config.accounts || typeof value.callbackUrl!=="string" || value.callbackUrl.length>4096 || typeof value.locale!=="string" || !isAccountsProvider(value.provider) || !isHash(value.stateHash)) return null;
  const environment=accountsExchangeEnvironment(config);
  if(!environment)return null;
  // The configured browser-origin list can contain development HTTP origins.
  // They must never enter an HTTPS production exchange.
  if(environment==="staging") {
    try {if(value.provider!=="keycloak" || !accountsStagingCallbackAllowed(new URL(value.callbackUrl)))return null;} catch {return null;}
  }
  if(environment==="production") {
    try {if(new URL(value.callbackUrl).protocol!=="https:")return null;} catch {return null;}
  }
  const entry = resolveAccountsEntry({locale:value.locale,query:{callbackUrl:value.callbackUrl},environment,websiteOrigin:config.website,accountsOrigin:config.accounts});
  if (!entry.href || new URL(entry.href).searchParams.get("callbackUrl") !== value.callbackUrl || entry.locale !== value.locale) return null;
  // Never mint a generic Web ticket for the Mail callback. Conversely a Mail
  // ticket may return only to its exact admitted origin and root path.
  const mailOrigin=accountsMailExchangeOrigin(config);
  if(value.audience!==undefined) {
    if(value.audience!=="zoemail" || !mailOrigin || value.callbackUrl!==mailOrigin+"/")return null;
  } else {
    const destination=new URL(value.callbackUrl);
    if([mailApplication.localOrigin,mailApplication.stagingOrigin,mailApplication.productionOrigin].some(origin=>origin===destination.origin))return null;
  }
  return {...(value.audience==="zoemail" ? {audience:"zoemail" as const} : {}),website:config.website,accounts:config.accounts,callbackUrl:value.callbackUrl,locale:value.locale,provider:value.provider,...(value.silent===true && value.switchAccount!==true && (value.audience===undefined || environment==="production")?{silent:true}:{}),...(value.switchAccount===true?{switchAccount:true}:{}),stateHash:value.stateHash};
}
function identityRecord(value:Record<string,unknown>|null):AccountsIdentity|null {
  if (!value || typeof value.userId!=="string" || !value.userId.trim() || value.userId.length>128 || !isAccountsProvider(value.provider)) return null;
  if (value.keycloakIdToken!==undefined && (value.provider!=="keycloak" || typeof value.keycloakIdToken!=="string" || value.keycloakIdToken.length>16384)) return null;
  const authority=activeAccountsSessionProof(value.authority);if(!authority)return null;
  return {userId:value.userId,provider:value.provider,authority,...(typeof value.keycloakIdToken==="string" ? {keycloakIdToken:value.keycloakIdToken} : {})};
}
export function flowUrl(config:AccountsExchangeConfig, path:typeof ACCOUNTS_START_PATH|typeof ACCOUNTS_ISSUE_PATH, flowId:string):URL {
  const url = new URL(path,config.accounts);url.searchParams.set("flow",flowId);return url;
}
export function parseFlowUrl(raw:string, config:AccountsExchangeConfig, path:typeof ACCOUNTS_START_PATH|typeof ACCOUNTS_ISSUE_PATH):string|null {
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return null;
  try {const u=new URL(raw,config.accounts);const flow=u.searchParams.get("flow");return u.origin===config.accounts && !u.username && !u.password && u.pathname===path && !u.hash && [...u.searchParams.keys()].length===1 && isExchangeOpaque(flow) ? flow : null;} catch {return null;}
}
export function exchangeReturnUrl(config:AccountsExchangeConfig, flowId:string, ticket:string, audience?:AccountsFlow["audience"]):URL {
  const destination=audience===undefined ? config.website : audience==="zoemail" ? accountsMailExchangeOrigin(config):null;
  if(!destination)throw Error("ACCOUNTS_PRODUCT_DISABLED");
  const url=new URL(WEB_EXCHANGE_PATH,destination);url.searchParams.set("flow",flowId);url.searchParams.set("ticket",ticket);return url;
}
export function accountsRetryUrl(config:AccountsExchangeConfig, flow?:Pick<AccountsFlow,"callbackUrl"|"locale"|"audience">, id?:string):URL {
  const url=new URL(`/${flow?.locale ?? "en"}/authenticate`,config.accounts);
  if(flow)url.searchParams.set("callbackUrl",flow.callbackUrl);
  if(flow?.audience==="zoemail" && isExchangeOpaque(id))url.searchParams.set("flow",id);
  url.searchParams.set("error","OAuthSignin");
  return url;
}

/** Reuse the dedicated identity Redis service; separate exact audience and key namespace. */
export function createAccountsExchangeStore(redis:AccountsExchangeRedis, config:AccountsExchangeConfig) {
  async function save(flow:AccountsFlow) {
    const id=exchangeOpaque();
    if(await redis.set(flowKey(id),JSON.stringify(flow),"EX",ACCOUNTS_FLOW_SECONDS,"NX")!=="OK")throw Error("ACCOUNTS_FLOW_UNAVAILABLE");
    return id;
  }
  return {
    async begin(input:Pick<AccountsFlow,"provider"|"locale"|"callbackUrl"|"audience"|"silent"|"switchAccount">) {
      const browserState=exchangeOpaque();
      const flow=flowRecord({...input,...config,stateHash:exchangeHash(browserState)},config);
      if (!flow) throw Error("ACCOUNTS_FLOW_INVALID");
      return {flowId:await save(flow),browserState};
    },
    // The Accounts picker cannot replace Mail's return target or browser binding.
    // Rotate the opaque flow once so simultaneous provider choices cannot both win.
    async selectMailProvider(id:string, provider:AccountsProvider, switchAccount:boolean) {
      if(!isExchangeOpaque(id) || accountsExchangeEnvironment(config)!=="production")return null;
      const raw=await redis.get(flowKey(id));
      const prior=flowRecord(record(raw),config);
      if(prior?.audience!=="zoemail")return null;
      const next=flowRecord({...prior,provider,silent:false,switchAccount},config);
      if(!next || await redis.getdel(flowKey(id))!==raw)return null;
      return save(next);
    },
    async read(flowId:string):Promise<AccountsFlow|null> {
      return isExchangeOpaque(flowId) ? flowRecord(record(await redis.get(flowKey(flowId))),config) : null;
    },
    async issue(flowId:string, identity:AccountsIdentity):Promise<string|null> {
      if(!isExchangeOpaque(flowId))return null;
      const verified=identityRecord({...identity});if(!verified)return null;
      const observed=flowRecord(record(await redis.get(flowKey(flowId))),config);
      if(!observed || (observed.provider!==verified.provider && (!observed.silent || accountsExchangeEnvironment(config)==="staging")))return null;
      const flow=flowRecord(record(await redis.getdel(flowKey(flowId))),config);
      if(!flow || JSON.stringify(flow)!==JSON.stringify(observed))return null;
      const ticket=exchangeOpaque();
      if(await redis.set(ticketKey(ticket),JSON.stringify({...flow,...verified,flowId}),"EX",ACCOUNTS_TICKET_SECONDS,"NX")!=="OK")throw Error("ACCOUNTS_TICKET_UNAVAILABLE");
      return ticket;
    },
    async redeem(flowId:string,ticket:string,browserState:string|((hash:string)=>string|undefined),
      audience?:AccountsFlow["audience"],failed?:(category:RedemptionFailure)=>void):Promise<AccountsTicket|null> {
      const reject=(reason:RedemptionFailure)=>{failed?.(reason);return null;};
      if(!isExchangeOpaque(flowId)||!isExchangeOpaque(ticket))return reject("ticket_invalid");
      // Consume exactly once, including on wrong audience or browser binding.
      const saved=await redis.getdel(ticketKey(ticket));
      if(!saved)return reject("ticket_missing");
      const raw=record(saved);
      if(!raw)return reject("ticket_invalid");
      if(raw.audience!==audience)return reject("audience");
      if(raw.flowId!==flowId)return reject("flow_binding");
      const flow=flowRecord(raw,config),identity=identityRecord(raw);
      if(!flow)return reject("ticket_invalid");
      if(!identity)return reject("identity_proof");
      const state=typeof browserState==="function"?browserState(flow.stateHash):browserState;
      if(!isExchangeOpaque(state))return reject("state_missing");
      if(!sameHash(flow.stateHash,exchangeHash(state)))return reject("state_binding");
      return {...flow,...identity,flowId};
    },
  };
}
