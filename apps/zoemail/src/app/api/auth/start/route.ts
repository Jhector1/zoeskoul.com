import {NextResponse,type NextRequest} from "next/server";
import {configuration,origin,headers} from "../../../../session";
import {getAccountsExchangeStore} from "@zoeskoul/platform-server/auth/accountsExchangeStore";
import {ACCOUNTS_START_PATH,ACCOUNTS_FLOW_SECONDS,WEB_EXCHANGE_COOKIE,accountsExchangeCookieOptions,flowUrl,isAccountsProvider} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
export async function POST(req:NextRequest) {
  try {
    const config=configuration(req);
    const provider=req.nextUrl.searchParams.get("provider");
    if(!isAccountsProvider(provider)) return new Response(null,{status:400,headers});
    const {flowId,browserState}=await (await getAccountsExchangeStore(config)).begin({
      provider,locale:"en",audience:"zoemail",callbackUrl:origin+"/"});
    const res=NextResponse.redirect(flowUrl(config,ACCOUNTS_START_PATH,flowId),{status:303,headers});
    res.cookies.set(WEB_EXCHANGE_COOKIE,browserState,{...accountsExchangeCookieOptions(config),maxAge:ACCOUNTS_FLOW_SECONDS});
    return res;
  } catch {return new Response("Sign-in unavailable",{status:503,headers});}
}
