import {NextResponse,type NextRequest} from "next/server";
import {getPrismaClient} from "@zoeskoul/db";
import {ACCOUNTS_LOGOUT_PATH} from "@zoeskoul/app-config/accounts";
import {accountsExchangeEnvironment} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {beginScopedLogout,logoutBinding} from "@zoeskoul/platform-server/auth/globalLogout";
import {configuration,session,headers,scope,auth} from "../../../../session";
export async function POST(req:NextRequest) {
  try {
    const c=configuration(req),actor=await session(req);
    const ticket=await beginScopedLogout(c,{product:accountsExchangeEnvironment(c)==="staging"?"zoemail":"website",locale:"en"},logoutBinding(actor),async()=>{
      const [r]=await getPrismaClient().$queryRaw<{ok:boolean}[]>
        `SELECT public.mail_revoke(${scope()},${actor.userId},${actor.authority.epoch}::uuid) AS ok`;
      return r?.ok===true;
    });
    if(!ticket) return new Response(null,{status:409,headers});
    await auth().signOut({redirect:false});
    const end=new URL(ACCOUNTS_LOGOUT_PATH,c.accounts);
    end.searchParams.set("ticket",ticket);
    return NextResponse.redirect(end,{status:303,headers});
  } catch {return new Response("Global sign-out unavailable",{status:503,headers});}
}
