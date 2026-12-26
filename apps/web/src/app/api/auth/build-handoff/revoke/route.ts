import {accountsExchangeRequested} from "@zoeskoul/app-config/accounts";
import { isServiceAuthorized } from "@/lib/auth/buildHandoffProtocol";
import { revokeBuildHandoffSession,readBuildHandoffSession,revokeUserBuildSessions } from "@/lib/auth/buildHandoffStore";
import { readLimitedHandoffJson } from "@/lib/auth/buildHandoffBody";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  try {
    if (!isServiceAuthorized(request.headers.get("authorization"))) return new Response(null, { status: 401 });
    if (Number(request.headers.get("content-length") || 0) > 512) return new Response(null, { status: 413 });
    const value = await readLimitedHandoffJson(request, 512);
    if (!value) return new Response(null, { status: 400 });
    if(value.scope!==undefined && value.scope!=="account" && value.scope!=="session")return new Response(null,{status:400});
    const sessionHash=typeof value.sessionHash==="string"?value.sessionHash:"";
    // Explicit logout only: callback cleanup retains its session-only scope.
    // Compatibility mode retains the existing session-scoped behavior.
    if(value.scope==="account" && accountsExchangeRequested()){
      const {accountsExchangeConfig,accountsAuthHostConfigured}=await import("@zoeskoul/platform-server/auth/accountsExchangeProtocol");
      const config=accountsExchangeConfig();
      if(!config||!accountsAuthHostConfigured(config,"website"))return new Response(null,{status:503});
      const session=await readBuildHandoffSession(sessionHash);
      if(session.authenticated&&session.user?.id){
        await revokeUserBuildSessions(session.user.id);
        return new Response(null,{status:204,headers:{"Cache-Control":"no-store"}});
      }
    }
    await revokeBuildHandoffSession(sessionHash);
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  } catch { return new Response(null, { status: 503 }); }
}
