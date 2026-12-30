import {NextResponse,type NextRequest} from "next/server";
import {getToken} from "next-auth/jwt";
import {accountsTokenSecureCookie} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {readActiveAccountsIdentity} from "@zoeskoul/platform-server/auth/accountsSessionAuthority";
import {configuredAccountsRequest,accountsRequestUrl} from "../../../../../lib/accountsRequest";
import {getAccountsExchangeStore} from "@zoeskoul/platform-server/auth/accountsExchangeStore";
import {ACCOUNTS_ISSUE_PATH,parseFlowUrl,exchangeReturnUrl,accountsRetryUrl,type AccountsFlow} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer"};
export async function GET(request:NextRequest) {
  const config=configuredAccountsRequest(request);
  if(!config)return new Response(null,{status:404,headers});
  if(request.headers.has("authorization"))return new Response(null,{status:403,headers});
  let flow:AccountsFlow|null=null, id:string|null=null;
  try {
    id=parseFlowUrl(accountsRequestUrl(request,config)?.href??"",config,ACCOUNTS_ISSUE_PATH);
    if(!id)throw Error("INVALID_FLOW");
    const store=await getAccountsExchangeStore(config);
    flow=await store.read(id);
    const token=await getToken({req:request,secret:process.env.AUTH_SECRET??process.env.NEXTAUTH_SECRET,secureCookie:accountsTokenSecureCookie(config)});
    // A pre-existing central JWT cannot authorize a different login flow.
    const identity=await readActiveAccountsIdentity(token,"accounts");
    if(!flow||!token||token.accounts_flow!==id||!identity||identity.provider!==flow.provider)throw Error("INVALID_AUTHENTICATION");
    const ticket=await store.issue(id,identity);
    if(!ticket)throw Error("INVALID_TICKET");
    // Retain the host-only central cookie. The absolute lifetime and durable
    // epoch are checked on every use; never extend the proof on exchange.
    return NextResponse.redirect(exchangeReturnUrl(config,id,ticket,flow.audience),{status:303,headers});
  } catch {return NextResponse.redirect(accountsRetryUrl(config,flow??undefined,id??undefined),{status:303,headers});}
}
