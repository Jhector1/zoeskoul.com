import { NextResponse } from "next/server";
import { authorizeV1FreeTextOperation } from "@/lib/billing/v1FreeWebsitePlanningAdmission";
import { checkV1Feature, isAdminEntitlementOverride } from "@/lib/billing/v1FeatureAccess";
import { BuildAccessError, getBuildProjectCommand, resolveBuildAccess } from "@zoeskoul/build-application";
import { enforceSameOriginPost } from "@zoeskoul/platform-server/http";
import { prisma } from "@zoeskoul/platform-server/prisma";
import { assertQuickSupportActor } from "@/lib/build/quickSupport";
import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { createPrismaBuildProjectReader } from "@/lib/build/readBuildProjects";
import { verifyZoeReactCandidateAtRunner } from "@/lib/build/zoeReactIsolatedBuild";
import { verifyTanstackWorkerEditCandidate } from "@/lib/build/zoeTanstackWorkerCandidate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function reply(requestId: string, data: Record<string, unknown>, status = 200) {
  const response = NextResponse.json({...data, requestId}, {status});
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("X-Request-Id", requestId);
  return response;
}

/** Build-only check of the canonical *saved* source. Never accepts client edits,
 * source contents, model instructions, provider settings or an arbitrary actor. */
export async function POST(req: Request, ctx: {params: Promise<{buildProjectId: string}>}) {
  const requestId = crypto.randomUUID();
  if (!enforceSameOriginPost(req)) return reply(requestId, {ok:false, code:"BUILD_FORBIDDEN"},403);
  let access: Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>;
  try {access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});}
  catch {return reply(requestId,{ok:false,code:"SESSION_AUTHORITY_UNAVAILABLE"},503);}
  if (!access.userId) return reply(requestId,{ok:false,code:"BUILD_AUTH_REQUIRED"},401);
  const canEditWithAi = resolveBuildAccess(access).canEditWithAi;
  let body: unknown;
  try {
    const raw = await req.text();
    if (Buffer.byteLength(raw,"utf8") > 256) return reply(requestId,{ok:false,code:"BUILD_VERIFY_INPUT_INVALID"},400);
    body = JSON.parse(raw);
  } catch {return reply(requestId,{ok:false,code:"BUILD_VERIFY_INPUT_INVALID"},400);}
  if (!body || typeof body !== "object" || Array.isArray(body) ||
    Object.keys(body).length !== 1 || !Object.hasOwn(body,"sourceVersion") ||
    !Number.isSafeInteger((body as {sourceVersion?:unknown}).sourceVersion) ||
    (body as {sourceVersion:number}).sourceVersion < 1)
    return reply(requestId,{ok:false,code:"BUILD_VERIFY_INPUT_INVALID"},400);
  const requestedVersion=(body as {sourceVersion:number}).sourceVersion;
  const {buildProjectId}=await ctx.params;
  try {
    // Use the same scoped, read-only policy as reviewed source application.
    // A Free account has no legacy AI FeatureGrant. No AI price approval,
    // credit reservation or provider call belongs in saved-source verification.
    const support=access.supportActor;
    // Only a fresh delegated identity from the server session may override
    // commercial admission. The customer's saved project remains the owner.
    const supportAuthorized=async()=>{
      if(!support)return true;
      if(!support.sessionHash||support.targetId!==access.userId)return false;
      try{await assertQuickSupportActor(prisma,support);return true;}
      catch(error){if(error instanceof Error&&error.message==="SUPPORT_ACCESS_DENIED")return false;throw error;}
    };
    if(!await supportAuthorized())return reply(requestId,{ok:false,code:"BUILD_FORBIDDEN"},403);
    const adminVerification=Boolean(support&&await isAdminEntitlementOverride(support.userId));
    const freeFunding = access.entitlements.length===0;
    if (!adminVerification && freeFunding) {
      const admission = await authorizeV1FreeTextOperation(access,"edit");
      if (admission.kind === "denied") return reply(requestId,{ok:false,code:admission.code},admission.status);
    } else if (!adminVerification) {
      const denial = await checkV1Feature(access.userId,"ai_edit");
      if (denial) return reply(requestId,{ok:false,code:denial.code},denial.status);
      if (!canEditWithAi) return reply(requestId,{ok:false,code:"BUILD_AI_EDIT_NOT_ENTITLED"},403);
    }
    const project=await getBuildProjectCommand({access,buildProjectId,reader:createPrismaBuildProjectReader(prisma)});
    if (!project) return reply(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
    if (project.status === "archived") return reply(requestId,{ok:false,code:"BUILD_PROJECT_ARCHIVED"},409);
    if (project.sourceVersion !== requestedVersion)
      return reply(requestId,{ok:false,code:"BUILD_VERIFY_STALE",message:"Source version changed. Reload before verifying."},409);
    // Retain the server-owned Worker rollout and exact saved-source boundary.
    // The scoped Free admission above authorizes only this TanStack build check.
    const general = canEditWithAi || freeFunding || adminVerification;
    if (project.stackId === "tanstack-start-v1" && project.specification && general) {
      const verification = await verifyTanstackWorkerEditCandidate({
        userId: access.userId, buildProjectId, workspace: project.workspace,
        edits: [], specification: project.specification, sourceVersion: project.sourceVersion,
        sourceKind: "saved", verificationId: requestId,
        requireRuntimeReceipt: general,
      });
      // Compilation is not a mutation. Recheck ownership and the saved head
      // after the isolated job; never present a result for a superseded source.
      const current = await prisma.buildProject.findFirst({where:{id:buildProjectId,
        status:{not:"archived"},codeProject:{ownerId:access.userId,archivedAt:null,
          currentVersion:requestedVersion}},select:{id:true}});
      if(!await supportAuthorized() || (adminVerification && support && !await isAdminEntitlementOverride(support.userId)))
        return reply(requestId,{ok:false,code:"BUILD_FORBIDDEN"},403);
      if (!current) return reply(requestId,{ok:false,code:"BUILD_VERIFY_STALE",message:"Source or project access changed. Reload before verifying."},409);
      return reply(requestId, {ok:true, verification});
    }
    // Expose only bounded capability codes, after the existing owner/version fence.
    if (project.stackId === "tanstack-start-v1") {
      if (!project.specification)
        return reply(requestId,{ok:false,code:"BUILD_VERIFY_SPECIFICATION_MISSING"},422);
      return reply(requestId,{ok:false,code:"BUILD_VERIFY_WORKER_DISABLED"},422);
    }
    if (!canEditWithAi || freeFunding || project.stackId !== "react-vite-v1" || !project.specification)
      return reply(requestId,{ok:false,code:"BUILD_VERIFY_STACK_UNSUPPORTED"},422);
    const verification=await verifyZoeReactCandidateAtRunner({
      userId:access.userId,buildProjectId,workspace:project.workspace,edits:[],
      specification:project.specification,sourceVersion:project.sourceVersion,
      sourceKind:"saved",correlationId:requestId,
    });
    return reply(requestId,{ok:true,verification});
  } catch(error) {
    if (error instanceof BuildAccessError) return reply(requestId,{ok:false,code:error.code},403);
    // Do not expose runner exceptions or private workspace content.
    console.error("[ZoeBuild saved build verification] unexpected",{requestId,kind:error instanceof Error?error.name:"unknown"});
    return reply(requestId,{ok:false,code:"BUILD_VERIFY_UNAVAILABLE"},503);
  }
}
