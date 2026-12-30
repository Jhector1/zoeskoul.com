import {NextResponse,type NextRequest} from "next/server";
import {ACCOUNTS_EXCHANGE_PROVIDER} from "@zoeskoul/platform-auth";
import {getAccountsExchangeStore} from "@zoeskoul/platform-server/auth/accountsExchangeStore";
import {WEB_EXCHANGE_COOKIE,accountsExchangeCookieOptions,isExchangeOpaque} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {configuration,origin,auth,headers,verify} from "../../../../../session";
export async function GET(req:NextRequest) {
  try {
    const config=configuration(req),query=req.nextUrl.searchParams;
    const flow=query.get("flow"),ticket=query.get("ticket"),state=req.cookies.get(WEB_EXCHANGE_COOKIE)?.value;
    if(query.size!==2 || !isExchangeOpaque(flow)||!isExchangeOpaque(ticket)||!isExchangeOpaque(state)) throw Error();
    const grant=await (await getAccountsExchangeStore(config)).redeem(flow,ticket,state,"zoemail");
    if(!grant || grant.callbackUrl!==origin()+"/" || !await verify(grant.userId,grant.authority)) throw Error();
    const result=await auth({id:grant.userId,email:null,name:null,image:null,provider:grant.provider,
      authority:grant.authority,keycloakIdToken:grant.keycloakIdToken}).signIn(ACCOUNTS_EXCHANGE_PROVIDER,
        {redirect:false,redirectTo:grant.callbackUrl});
    if(result!==grant.callbackUrl) throw Error();
    const res=NextResponse.redirect(grant.callbackUrl,{status:303,headers});
    res.cookies.set(WEB_EXCHANGE_COOKIE,"",{...accountsExchangeCookieOptions(config),maxAge:0});
    return res;
  } catch {return new Response("Expired sign-in or business access unavailable. Return to ZoeMail to retry.",{status:403,headers});}
}
