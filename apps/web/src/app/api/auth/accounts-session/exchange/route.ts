import {navigationMarker,navigationCookie,navigationOptions} from "@zoeskoul/platform-server/auth/navigation";
import {NextResponse,type NextRequest} from "next/server";
import {signIn} from "@/lib/auth";
import {prisma} from "@/lib/prisma";
import {completeAccountsExchange,reportExchangeFailure} from "@zoeskoul/platform-auth/accounts-exchange";
import {accountsExchangeConfig,accountsAuthHostConfigured,accountsWebsiteRequestAllowed,expiredExchangeCookie,accountsRetryUrl} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {getAccountsExchangeStore} from "@zoeskoul/platform-server/auth/accountsExchangeStore";
import {verifyAccountsSessionAuthority,readActiveAccountsIdentity} from "@zoeskoul/platform-server/auth/accountsSessionAuthority";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer"};

export async function GET(request:NextRequest) {
  const config=accountsExchangeConfig();
  if(!config||!accountsAuthHostConfigured(config,"website")||!accountsWebsiteRequestAllowed(request,config)){
    reportExchangeFailure("website","configuration");
    return new Response(null,{status:404,headers});
  }
  if(request.headers.has("authorization")){
    reportExchangeFailure("website","request");
    return new Response(null,{status:403,headers});
  }
  const result=await completeAccountsExchange(request,{
    product:"website",origin:config.website,store:()=>getAccountsExchangeStore(config),
    verify:verifyAccountsSessionAuthority,signIn,
    async profile(grant){
      const user=await prisma.user.findUnique({where:{id:grant.userId},select:{id:true,name:true,email:true,image:true}});
      if(!user)return null;
      if(grant.silent){
        const {getToken}=await import("next-auth/jwt");
        const previous=await readActiveAccountsIdentity(await getToken({req:request,secureCookie:true,
          secret:process.env.AUTH_SECRET??process.env.NEXTAUTH_SECRET}),"website");
        if(previous && previous.authority.browser!==grant.authority.browser){
          const {endBrowserLogin}=await import("@zoeskoul/platform-server/auth/browserAuthority");
          if(!await endBrowserLogin(previous.userId,previous.authority) &&
            await verifyAccountsSessionAuthority(previous.userId,previous.authority))return null;
        }
      }
      return user;
    },
  });
  const response=NextResponse.redirect(result.ok?result.target:accountsRetryUrl(config),{status:303,headers});
  if(result.cookie)response.cookies.set(result.cookie,"",expiredExchangeCookie(config));
  if(result.ok){
    const {target,authority}=result;
    if(authority.browser && target.origin===config.website && !target.pathname.startsWith("/api/"))
      response.cookies.set(navigationCookie,navigationMarker("web",target.pathname+target.search,authority.browser,
        process.env.AUTH_SECRET??process.env.NEXTAUTH_SECRET??""),navigationOptions);
  }
  return response;
}
