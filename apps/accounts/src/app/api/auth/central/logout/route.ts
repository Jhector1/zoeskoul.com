import {NextResponse,type NextRequest} from "next/server";
import {getToken} from "next-auth/jwt";
import {accountsTokenSecureCookie} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {centralAuth} from "../../../../../lib/centralAuth";
import {configuredAccountsRequest} from "../../../../../lib/accountsRequest";
import {readActiveAccountsIdentity} from "@zoeskoul/platform-server/auth/accountsSessionAuthority";
import {getBuildHandoffRedisReady} from "@zoeskoul/platform-server/auth/handoffRedis";
import {revokeAccountSessions} from "@zoeskoul/platform-server/auth/revokeAccountSessions";
import {buildKeycloakEndSessionUrl} from "@zoeskoul/platform-server/auth/providerLogout";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {websiteRoutingLocale} from "@zoeskoul/app-config";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer"};
// Same-origin browser POST only. No logout ticket, user ID or redirect supplied
// by the caller can authorize another account or an external destination.
export async function POST(request:NextRequest){
  const config=configuredAccountsRequest(request);
  if(!config)return new Response(null,{status:404,headers});
  if(request.headers.get("origin")!==config.accounts || request.headers.has("authorization"))return new Response(null,{status:403,headers});
  try{
    const token=await getToken({req:request,secret:process.env.AUTH_SECRET??process.env.NEXTAUTH_SECRET,secureCookie:accountsTokenSecureCookie(config)});
    const identity=await readActiveAccountsIdentity(token,"accounts");
    const target=new URL(`/${websiteRoutingLocale(request.nextUrl.searchParams.get("locale")??"en")}`,config.website).toString();
    if(identity)await revokeAccountSessions(prisma,identity.userId,getBuildHandoffRedisReady);
    await (await centralAuth(config)).signOut({redirect:false,redirectTo:config.accounts});
    const provider=identity?.provider==="keycloak"?buildKeycloakEndSessionUrl({issuer:process.env.KEYCLOAK_ISSUER,clientId:process.env.KEYCLOAK_CLIENT_ID,postLogoutRedirect:target,idToken:identity.keycloakIdToken??null}):null;
    return NextResponse.redirect(provider??target,{status:303,headers});
  }catch{return new Response("Session revocation unavailable",{status:503,headers});}
}
