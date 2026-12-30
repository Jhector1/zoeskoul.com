import { navigationMarker,navigationCookie,navigationOptions } from "@zoeskoul/platform-server/auth/navigation";
import {NextResponse,type NextRequest} from "next/server";
import {signIn} from "@/lib/auth";
import {prisma} from "@/lib/prisma";
import {ACCOUNTS_EXCHANGE_PROVIDER} from "@zoeskoul/platform-auth";
import {withVerifiedAccountsIdentity} from "@/lib/auth/accountsVerifiedIdentity";
import {accountsExchangeConfig,accountsAuthHostConfigured,accountsWebsiteRequestAllowed,accountsExchangeCookieOptions,type AccountsExchangeConfig,accountsRetryUrl,isExchangeOpaque,WEB_EXCHANGE_COOKIE} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer"};
function clear(response:NextResponse,config:AccountsExchangeConfig,name:string){response.cookies.set(name,"",{...accountsExchangeCookieOptions(config),maxAge:0});return response;}
export async function GET(request:NextRequest) {
  const config=accountsExchangeConfig();
  if(!config||!accountsAuthHostConfigured(config,"website")||!accountsWebsiteRequestAllowed(request,config))return new Response(null,{status:404,headers});
  if(request.headers.has("authorization"))return new Response(null,{status:403,headers});
  const reject=()=>clear(NextResponse.redirect(accountsRetryUrl(config),{status:303,headers}),config,name);
  const query=request.nextUrl.searchParams;
  const flow=query.get("flow"),ticket=query.get("ticket"),name=isExchangeOpaque(flow)&&request.cookies.has(WEB_EXCHANGE_COOKIE+"-"+flow)?WEB_EXCHANGE_COOKIE+"-"+flow:WEB_EXCHANGE_COOKIE,
    state=request.cookies.get(name)?.value;
  if([...query.keys()].length!==2||!isExchangeOpaque(flow)||!isExchangeOpaque(ticket)||!isExchangeOpaque(state))return reject();
  try {
    const {getAccountsExchangeStore}=await import("@zoeskoul/platform-server/auth/accountsExchangeStore");
    const grant=await (await getAccountsExchangeStore(config)).redeem(flow,ticket,state);
    if(!grant)return reject();
    const {verifyAccountsSessionAuthority,readActiveAccountsIdentity}=await import("@zoeskoul/platform-server/auth/accountsSessionAuthority");
    if(!await verifyAccountsSessionAuthority(grant.userId,grant.authority))return reject();
    const user=await prisma.user.findUnique({where:{id:grant.userId},select:{id:true,name:true,email:true,image:true}});
    if(!user)return reject();
    if(grant.silent){
      const {getToken}=await import("next-auth/jwt");
      const previous=await readActiveAccountsIdentity(await getToken({req:request,secureCookie:true,
        secret:process.env.AUTH_SECRET??process.env.NEXTAUTH_SECRET}),"website");
      if(previous && previous.authority.browser!==grant.authority.browser){
        const {endBrowserLogin}=await import("@zoeskoul/platform-server/auth/browserAuthority");
        if(!await endBrowserLogin(previous.userId,previous.authority) &&
          await verifyAccountsSessionAuthority(previous.userId,previous.authority))return reject();
      }
    }
    // Auth.js issues its normal host-only Web session; never copy an Accounts JWT.
    const result:unknown=await withVerifiedAccountsIdentity({...user,provider:grant.provider,keycloakIdToken:grant.keycloakIdToken,authority:grant.authority},()=>signIn(ACCOUNTS_EXCHANGE_PROVIDER,{redirect:false,redirectTo:grant.callbackUrl}));
    if(typeof result!=="string"||new URL(result,config.website).toString()!==grant.callbackUrl)return reject();
    const response=clear(NextResponse.redirect(grant.callbackUrl,{status:303,headers}),config,name);
    const target=new URL(grant.callbackUrl);
    if(grant.authority.browser && target.origin===config.website && !target.pathname.startsWith("/api/"))
      response.cookies.set(navigationCookie,navigationMarker("web",target.pathname+target.search,grant.authority.browser,
        process.env.AUTH_SECRET??process.env.NEXTAUTH_SECRET??""),navigationOptions);
    return response;
  } catch {return reject();}
}
