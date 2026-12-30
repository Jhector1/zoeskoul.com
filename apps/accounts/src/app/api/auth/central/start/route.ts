import {NextResponse,type NextRequest} from "next/server";
import {getToken} from "next-auth/jwt";
import {accountsTokenSecureCookie} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {readActiveAccountsIdentity} from "@zoeskoul/platform-server/auth/accountsSessionAuthority";
import {centralAuth} from "../../../../../lib/centralAuth";
import {configuredAccountsRequest,accountsRequestUrl} from "../../../../../lib/accountsRequest";
import {getAccountsExchangeStore} from "@zoeskoul/platform-server/auth/accountsExchangeStore";
import {ACCOUNTS_START_PATH,ACCOUNTS_ISSUE_PATH,parseFlowUrl,flowUrl,exchangeReturnUrl,accountsRetryUrl,type AccountsFlow} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer"};
export async function GET(request:NextRequest) {
  const config=configuredAccountsRequest(request);
  if(!config)return new Response(null,{status:404,headers});
  if(request.headers.has("authorization"))return new Response(null,{status:403,headers});
  let flow:AccountsFlow|null=null;
  try {
    const id=parseFlowUrl(accountsRequestUrl(request,config)?.href??"",config,ACCOUNTS_START_PATH);
    if(!id)throw Error("INVALID_FLOW");
    const store=await getAccountsExchangeStore(config);
    flow=await store.read(id);
    if(!flow)throw Error("INVALID_FLOW");
    const token=await getToken({req:request,secret:process.env.AUTH_SECRET??process.env.NEXTAUTH_SECRET,secureCookie:accountsTokenSecureCookie(config)});
    const identity=await readActiveAccountsIdentity(token,"accounts");
    // Reuse SSO only for the provider the user selected. A different provider
    // is an explicit fresh authentication, not silent account switching.
    if (flow.silent && !identity) {
      const login=new URL("/"+flow.locale+"/authenticate",config.accounts);
      login.searchParams.set("callbackUrl",flow.callbackUrl);
      return NextResponse.redirect(login,{status:303,headers});
    }
    if(!flow.switchAccount && identity && (flow.silent || identity.provider===flow.provider)){
      const ticket=await store.issue(id,identity);
      if(!ticket)throw Error("INVALID_TICKET");
      return NextResponse.redirect(exchangeReturnUrl(config,id,ticket,flow.audience),{status:303,headers});
    }
    const result:unknown=await (await centralAuth(config)).signIn(flow.provider,{redirect:false,redirectTo:flowUrl(config,ACCOUNTS_ISSUE_PATH,id).toString()},flow.switchAccount?{prompt:flow.provider==="google"?"select_account":"login"}:undefined);
    if(typeof result!=="string")throw Error("INVALID_PROVIDER_URL");
    const provider=new URL(result);
    if((provider.protocol!=="https:"&&!(!accountsTokenSecureCookie(config)&&provider.protocol==="http:"&&["localhost","127.0.0.1","[::1]"].includes(provider.hostname)))||provider.username||provider.password)throw Error("INVALID_PROVIDER_URL");
    return NextResponse.redirect(provider,{status:303,headers});
  } catch {return NextResponse.redirect(accountsRetryUrl(config,flow??undefined),{status:303,headers});}
}
