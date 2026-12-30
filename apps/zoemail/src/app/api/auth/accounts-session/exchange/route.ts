import {NextResponse,type NextRequest} from "next/server";
import {completeAccountsExchange,reportExchangeFailure} from "@zoeskoul/platform-auth/accounts-exchange";
import {getAccountsExchangeStore} from "@zoeskoul/platform-server/auth/accountsExchangeStore";
import {expiredExchangeCookie} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {configuration,origin,auth,headers,verifySession} from "../../../../../session";

export async function GET(request:NextRequest) {
  const reject=()=>new NextResponse("Sign-in could not be completed. Return to ZoeMail to retry.",{status:403,headers});
  let config;
  try {config=configuration(request);}
  catch {
    reportExchangeFailure("zoemail","configuration");
    return reject();
  }
  const result=await completeAccountsExchange(request,{
    product:"zoemail",origin:origin(),store:()=>getAccountsExchangeStore(config),
    verify:verifySession,signIn:(provider,options)=>auth().signIn(provider,options),
  });
  const response=result.ok?NextResponse.redirect(result.target,{status:303,headers}):reject();
  if(result.cookie)response.cookies.set(result.cookie,"",expiredExchangeCookie(config));
  return response;
}
