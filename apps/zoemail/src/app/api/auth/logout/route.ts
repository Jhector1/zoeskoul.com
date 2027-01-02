import {NextResponse,type NextRequest} from "next/server";
import {getPrismaClient} from "@zoeskoul/db";
import {ACCOUNTS_LOGOUT_PATH} from "@zoeskoul/app-config/accounts";
import {accountsTokenSecureCookie,accountsExchangeEnvironment} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {beginLogout,logoutBinding} from "@zoeskoul/platform-server/auth/globalLogout";
import {retryBrowserRevocation,type BrowserSessionRevoker} from "@zoeskoul/platform-server/auth/browserAuthority";
import {accountsClaims} from "@zoeskoul/platform-server/auth/accountsSessionAuthority";
import {readPlatformToken} from "@zoeskoul/platform-auth";
import {attestMailRuntime} from "../../../../runtime";
import {configuration,session,headers,scope,auth,directoryShell,attestDirectory} from "../../../../session";
export async function POST(req:NextRequest) {
  try {
    const c=configuration(req);
    const revoke: BrowserSessionRevoker = async(userId,epoch,hashes)=>{
        if(directoryShell()){
          await attestDirectory();
          const [row]=await getPrismaClient().$queryRaw<{ok:boolean}[]>
            `SELECT public.mail_directory_logout(${userId},${epoch}::uuid,${JSON.stringify(hashes)}::jsonb) AS ok`;
          if(!row?.ok)throw Error("MAIL_SESSION_REVOCATION_FAILED");
          return;
        }
        const [r]=await getPrismaClient().$queryRaw<{ok:boolean}[]>
          `SELECT public.mail_revoke_browser(${scope()},${userId},${epoch}::uuid,${JSON.stringify(hashes)}::jsonb) AS ok`;
        if(r?.ok!==true)throw Error("MAIL_SESSION_REVOCATION_FAILED");
      };
    let actor;
    try { actor=await session(req); }
    catch {
      if(directoryShell())await attestDirectory();else await attestMailRuntime(scope());
      const claims=accountsClaims(await readPlatformToken({req,secret:process.env.AUTH_SECRET!,secureCookie:accountsTokenSecureCookie(c)}),"zoemail");
      if(!claims || (accountsExchangeEnvironment(c)==="staging" && claims.provider!=="keycloak") || !await retryBrowserRevocation(claims.userId,claims.authority,revoke)) throw Error();
      await auth().signOut({redirect:false});
      return new Response(null,{status:204,headers});
    }
    const ticket=await beginLogout(c,{product:accountsExchangeEnvironment(c)!=="development"?"zoemail":"website",locale:"en"},
      actor.userId,actor.authority.epoch,logoutBinding(actor),actor.authority,revoke);
    if(!ticket) return new Response(null,{status:409,headers});
    await auth().signOut({redirect:false});
    const end=new URL(ACCOUNTS_LOGOUT_PATH,c.accounts);
    end.searchParams.set("ticket",ticket);
    return NextResponse.redirect(end,{status:303,headers});
  } catch {return new Response("Global sign-out unavailable",{status:503,headers});}
}
