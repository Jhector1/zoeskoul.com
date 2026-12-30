import {NextRequest,NextResponse} from "next/server";
import {getAccountsExchangeStore} from "@zoeskoul/platform-server/auth/accountsExchangeStore";
import {accountsRetryUrl} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {currentAccountsFlow,withSignupCallback} from "@zoeskoul/platform-server/auth/signupContext";
import {centralAuth} from "../../../../lib/centralAuth";
import {configuredAccountsRequest} from "../../../../lib/accountsRequest";
export const runtime="nodejs";
export const dynamic="force-dynamic";
async function handle(request:NextRequest,method:"GET"|"POST") {
  const config=configuredAccountsRequest(request);
  // Only provider callbacks are public. Sign-in is
  // initiated by the validated flow route using the existing Auth.js action.
  if(!config||!/^\/api\/auth\/callback\/(google|keycloak)$/.test(request.nextUrl.pathname))return new Response(null,{status:404,headers:{"Cache-Control":"no-store"}});
  // An OAuth login is never a request to link a new provider to the previous
  // user. Keep state, PKCE and the callback cookie. centralAuth still sees the
  // original headers for browser revocation after successful authentication.
  const login=new NextRequest(request);
  const sessionCookie=/^(?:__Secure-)?authjs\.session-token/;
  const previous=login.cookies.getAll().filter(c=>sessionCookie.test(c.name));
  for(const {name} of previous)login.cookies.delete(name);
  return withSignupCallback(request,async()=>{
    const result=await (await centralAuth(config)).handlers[method](login);
    const response=new NextResponse(result.body,{status:result.status,headers:result.headers});
    // Auth.js cannot expire chunks it did not see. Retire leftover chunks only
    // when it actually replaces the session, never on a provider conflict.
    if(response.cookies.getAll().some(c=>sessionCookie.test(c.name) && c.value)){
      for(const {name} of previous)if(!response.cookies.has(name))
        response.cookies.set(name,"",{path:"/",httpOnly:true,secure:config.accounts.startsWith("https:"),maxAge:0});
    }
    const id=currentAccountsFlow(), location=response.headers.get("location");
    if(!id || !location)return response;
    const url=new URL(location,config.accounts);
    const error=url.searchParams.get("error");
    if(url.origin!==config.accounts || url.pathname!=="/authenticate" || !error)return response;
    // Auth.js error redirects omit callbackUrl. Only recover it from the
    // unconsumed, provider-bound central flow, never from a product label.
    const flow=await (await getAccountsExchangeStore(config)).read(id);
    if(flow?.audience!=="zoemail")return response;
    const retry=accountsRetryUrl(config,flow,id);
    retry.searchParams.set("error",error);
    response.headers.set("location",retry.href);
    return response;
  });
}
export const GET=(request:NextRequest)=>handle(request,"GET");
export const POST=(request:NextRequest)=>handle(request,"POST");
