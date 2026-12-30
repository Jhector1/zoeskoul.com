import {AsyncLocalStorage} from "node:async_hooks";
import type {VerifiedAccountsIdentity} from "./index";

export const ACCOUNTS_EXCHANGE_PROVIDER = "zoe-accounts-exchange";
export const WEB_EXCHANGE_COOKIE = "zoe-accounts-exchange-state";
export const isExchangeOpaque = (value:unknown):value is string =>
  typeof value==="string" && /^[A-Za-z0-9_-]{43}$/.test(value);
export const exchangeStateCookie = (key:string) => WEB_EXCHANGE_COOKIE+"-"+key;

const scope = new AsyncLocalStorage<VerifiedAccountsIdentity>();
export const withVerifiedAccountsIdentity = <T>(identity:VerifiedAccountsIdentity,run:()=>T):T =>
  scope.run(identity,run);
export const verifiedAccountsIdentity = () => scope.getStore() ?? null;

export type RedemptionFailure = "ticket_missing"|"ticket_invalid"|"audience"|"flow_binding"|
  "identity_proof"|"state_missing"|"state_binding";
type Failure = RedemptionFailure|"request"|"configuration"|"store"|"redemption"|"callback"|
  "authority"|"authority_unavailable"|"profile"|"session_issuance"|"session_redirect";
type Grant = Pick<VerifiedAccountsIdentity,"provider"|"authority"|"keycloakIdToken"> & {
  userId:string; callbackUrl:string; audience?:"zoemail"; silent?:boolean;
};
type Profile = Pick<VerifiedAccountsIdentity,"id"|"name"|"email"|"image">;
type RequestState = {
  nextUrl:{searchParams:URLSearchParams};
  cookies:{get(name:string):{value:string}|undefined};
};
type Redemption = {
  redeem(flow:string,ticket:string,state:(hash:string)=>string|undefined,
    audience:"zoemail"|undefined,failed:(category:RedemptionFailure)=>void):Promise<Grant|null>;
};

export function reportExchangeFailure(product:"website"|"zoemail",category:Failure) {
  // No request, URL, user identifiers, exception text or provider response.
  console.warn("Accounts session exchange",product,category);
}

/** Only the consuming product owns the Auth.js cookie. The authority store
 * attests the callback before returning the single-use, browser-bound grant. */
export async function completeAccountsExchange(request:RequestState, options:{
  product:"website"|"zoemail";
  origin:string;
  store:()=>Promise<Redemption>;
  verify:(userId:string,proof:Grant["authority"])=>Promise<boolean>;
  profile?:(grant:Grant)=>Promise<Profile|null>;
  signIn:(provider:string,options:{redirect:false;redirectTo:string})=>Promise<unknown>;
}) {
  let category:Failure="request";
  let cookie:string|undefined;
  const fail=()=>{
    reportExchangeFailure(options.product,category);
    return {ok:false as const,cookie};
  };
  try {
    const query=request.nextUrl.searchParams;
    const flow=query.get("flow"),ticket=query.get("ticket");
    if(query.size!==2 || !isExchangeOpaque(flow) || !isExchangeOpaque(ticket))return fail();
    const audience=options.product==="zoemail"?"zoemail":undefined;
    category="store";
    const store=await options.store();
    category="redemption";
    const grant=await store.redeem(flow,ticket,hash=>{
      // Mail provider selection rotates the flow ID. Its original state hash
      // remains stable. Web silent entry uses the flow ID. Keep legacy callers.
      const scoped=exchangeStateCookie(audience?hash:flow);
      const name=request.cookies.get(scoped)?scoped:WEB_EXCHANGE_COOKIE;
      const state=request.cookies.get(name)?.value;
      if(state)cookie=name;
      return state;
    },audience,reason=>{category=reason;});
    if(!grant)return fail();
    category="callback";
    const target=new URL(grant.callbackUrl);
    if(grant.audience!==audience || target.username || target.password ||
      (audience && grant.callbackUrl!==options.origin+"/"))return fail();
    category="authority_unavailable";
    if(!await options.verify(grant.userId,grant.authority)){
      category="authority";
      return fail();
    }
    category="profile";
    const profile=options.profile ? await options.profile(grant) :
      {id:grant.userId,name:null,email:null,image:null};
    if(!profile || profile.id!==grant.userId)return fail();
    category="session_issuance";
    const result=await withVerifiedAccountsIdentity({...profile,provider:grant.provider,
      keycloakIdToken:grant.keycloakIdToken,authority:grant.authority},()=>
      options.signIn(ACCOUNTS_EXCHANGE_PROVIDER,{redirect:false,redirectTo:grant.callbackUrl}));
    category="session_redirect";
    if(typeof result!=="string" || !result ||
      (audience ? result : new URL(result,options.origin).href)!==grant.callbackUrl)return fail();
    return {ok:true as const,cookie,target,authority:grant.authority};
  } catch {return fail();}
}
