import "server-only";

import {readSupportContext,supportCookie} from "@/lib/auth/supportSession";
import {readDurableSupportActor,type QuickSupportActor} from "./quickSupport";
import { cookies } from "next/headers";
import type { BuildAccessSnapshot } from "@zoeskoul/build-application";
import { durableGenerationBinding } from "./zoeDurableGenerationGrant";
import { EMPTY_SESSION, readBuilderSession, readBuilderSessionStatus, SESSION_COOKIE } from "@/lib/auth/buildHandoff";
import { loadBuildAccessSnapshot } from "@/lib/build/buildAccessSnapshot";
import {readGenerationAuthority} from "@zoeskoul/db/zoe-generation-authority";
import {prisma} from "@zoeskoul/platform-server/prisma";

/** ZoeBuild consumes a Web-validated, revocable identity; it never reads Web Auth.js cookies. */
export async function loadCurrentBuildAccessSnapshot(
  request?: Request,
  options?: Readonly<{ requireAuthority?: boolean }>,
): Promise<BuildAccessSnapshot & {supportActor?:QuickSupportActor}> {
  const bound=request&&durableGenerationBinding(request);
  if(bound){
    await bound.ownership.check();
    if(bound.grant.expiresAt<=Date.now())return loadBuildAccessSnapshot("");
    const authority=await readGenerationAuthority(prisma,{userId:bound.scope.userId,sessionHash:bound.grant.sessionHash});
    if(authority!=="active")return loadBuildAccessSnapshot("");
    const access=await loadBuildAccessSnapshot(bound.scope.userId);
    if((access.entitlements.length===0)!==(bound.grant.funding==="free_generation"))return loadBuildAccessSnapshot("");
    // Durable and interactive operations use the same authenticated delegated actor.
    const supportActor=await readDurableSupportActor(prisma,bound.scope.userId,bound.grant.sessionHash);
    await bound.ownership.check();
    return supportActor?{...access,supportActor}:access;
  }
  if((await supportCookie(request))!==undefined){
    const context=await readSupportContext(request);
    if(!context)return loadBuildAccessSnapshot("");
    return {...await loadBuildAccessSnapshot(context.targetId),supportActor:{userId:context.actorId,reason:context.reason,sessionHash:context.sessionHash,targetId:context.targetId}};
  }
  const cookieHeader = request?.headers.get("cookie");
  let token: string | undefined;
  if (request) {
    // Use the server cookie parser rather than substring matching.
    const { NextRequest } = await import("next/server");
    token = new NextRequest("https://zoebuild.invalid/", {
      headers: { cookie: cookieHeader || "" },
    }).cookies.get(SESSION_COOKIE)?.value;
  } else {
    token = (await cookies()).get(SESSION_COOKIE)?.value;
  }
  // Financial read routes must not report 401 when central auth is actually 503.
  // They also must never trust a cached/stale identity during an outage.
  if (options?.requireAuthority) {
    const checked = await readBuilderSessionStatus(token);
    if (checked.kind === "unavailable") throw new Error("BUILDER_SESSION_AUTHORITY_UNAVAILABLE");
    const session = checked.kind === "authenticated" ? checked.session : EMPTY_SESSION;
    return loadBuildAccessSnapshot(session.authenticated ? session.user.id : "");
  }
  const session = await readBuilderSession(token);
  return loadBuildAccessSnapshot(session.authenticated ? session.user.id : "");
}
