import {accountsExchangeRequested, logoutOrigins} from "@zoeskoul/app-config/accounts";
import { handoffBuilderOrigin, isServiceAuthorized } from "@/lib/auth/buildHandoffProtocol";
import { revokeBuildHandoffSession,builderLogoutAuthority } from "@/lib/auth/buildHandoffStore";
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
      if (logoutOrigins(config.website).builder !== handoffBuilderOrigin()) return new Response(null, {status: 503});
      const {beginLogout, builderEpochBinding, logoutHeaders: headers} = await import("@zoeskoul/platform-server/auth/globalLogout");
      const session = await builderLogoutAuthority(sessionHash);
      if (!session) return Response.json({expired: true}, {headers});
      const locale = typeof value.locale === "string" ? value.locale : "en";
      const ticket = await beginLogout(config, {product: "builder", locale}, session.userId, session.epoch,
        session.binding ?? builderEpochBinding(session.userId, session.epoch));
      return ticket ? Response.json({ticket}, {headers}) : new Response(null, {status: 409, headers});
    }
    await revokeBuildHandoffSession(sessionHash);
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  } catch { return new Response(null, { status: 503 }); }
}
