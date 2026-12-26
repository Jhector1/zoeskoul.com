import {revisionVerificationSummary} from "@/lib/build/zoeVerifiedCandidateEvidence";
import { NextResponse } from "next/server";
import { Prisma } from "@zoeskoul/db";
import {
  BuildAccessError, BuildSourceConflictError, getBuildProjectCommand,
} from "@zoeskoul/build-application";
import { prisma } from "@zoeskoul/platform-server/prisma";
import { enforceBuildMutationOrigin } from "@/lib/server/enforceBuildMutationOrigin";
import { rateLimit } from "@zoeskoul/platform-server/security/ratelimit";
import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { createPrismaBuildProjectReader } from "@/lib/build/readBuildProjects";
import { BuildWorkspaceMutationError, parseBuildWorkspaceMutation } from "@/lib/build/buildWorkspaceMutation";
import {readOwnedBuildRevisionInspection,isManagedBinaryReadCutoverEnabled} from "@/lib/build/prismaManagedBinaryRead";
import { verifyZoeReactCandidateAtRunner } from "@/lib/build/zoeReactIsolatedBuild";
import { buildRevisionFilePreview, parseRevisionRestoreRequest } from "@/lib/build/sourceRevisionPolicy";
import { restoreSavedReactVersion, restoreSavedBuildVersion, SavedReactRestoreError } from "@/lib/build/restoreSavedReactVersion";
import { ORDINARY_HISTORY_RESTORE_NOTE, ordinaryTanstackRestoreAvailable, hasManagedBinaryRevisionMarker } from "@/lib/build/savedRevisionRestorePolicy";
import {readOwnedCurrentAgentAppliedRevision} from "@/lib/build/zoeSavedRepairProvenance";
import { activeSavedHistoryVersion } from "@/lib/build/activeSavedHistoryVersion";
import { MANAGED_INTERNAL_HISTORY_NOTES } from "@/lib/build/prismaManagedBinaryPort";
import { restoreManagedBinaryHistory } from "@/lib/build/managedBinarySourceWriter";
import {managedBinaryWriteLane} from "@/lib/build/managedBinaryPrismaPolicy";
import { ManagedBinaryRevisionError } from "@/lib/build/managedBinaryRevision";
import { compareSavedVersionSnapshots } from "@/lib/build/compareSavedVersions";
import { historicalReactSourceMetadata, historicReactRecoverySpecification,
  restoreHistoricalReactRevision, HistoricalReactRestoreError } from "@/lib/build/restoreHistoricalReactRevision";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = {params: Promise<{buildProjectId: string}>};

function reply(requestId: string, payload: Record<string, unknown>, status = 200) {
  const res = NextResponse.json({...payload, requestId}, {status});
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("X-Request-Id", requestId);
  return res;
}

async function owner(req: Request, ctx: Context) {
  const access = await loadCurrentBuildAccessSnapshot(req, {requireAuthority: true});
  if (!access.userId) return {access, project: null};
  const {buildProjectId} = await ctx.params;
  const project = await getBuildProjectCommand({
    access, buildProjectId, reader: createPrismaBuildProjectReader(prisma,{allowUncommitted:true,metadataOnly:true}),
  });
  return {access, project};
}

/** List metadata only; historical source is fetched on explicit user selection. */
export async function GET(req: Request, ctx: Context) {
  const requestId = crypto.randomUUID();
  try {
    const {access, project} = await owner(req, ctx);
    if (!access.userId) return reply(requestId, {ok:false, code:"BUILD_AUTH_REQUIRED"}, 401);
    if (!project) return reply(requestId, {ok:false, code:"BUILD_PROJECT_NOT_FOUND"}, 404);
    if (project.status === "archived") return reply(requestId, {ok:false, code:"BUILD_PROJECT_ARCHIVED"}, 409);
    const url = new URL(req.url);
    const scopeOnly = url.searchParams.size===1 && url.searchParams.get("scope")==="current";
    // Read the owner-scoped source head and its active-history marker. The
    // sourceVersion remains the internal CAS token used for save/restore.
    const currentSource = await prisma.codeProject.findFirst({
      where: {id: project.codeProjectId, ownerId: access.userId, archivedAt: null},
      select: {currentVersion: true, meta: true, settings: !scopeOnly, visibility: !scopeOnly, shareToken: !scopeOnly},
    });
    if (!currentSource) return reply(requestId, {ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
    const activeVersion = activeSavedHistoryVersion(currentSource.currentVersion, currentSource.meta);
    if (currentSource.currentVersion===0) return scopeOnly || url.searchParams.size===0
      ? reply(requestId,{ok:true,currentVersion:0,activeVersion:null,hasMore:false,revisions:[]})
      : reply(requestId,{ok:false,code:"BUILD_REVISION_NOT_FOUND"},404);
    if(scopeOnly){
      const appliedRevision=await readOwnedCurrentAgentAppliedRevision(prisma,{userId:access.userId,
        projectId:project.buildProjectId,sourceVersion:currentSource.currentVersion});
      return reply(requestId,{ok:true,currentVersion:currentSource.currentVersion,activeVersion,appliedRevision});
    }
    const rawVersion = url.searchParams.get("version");
    // Server-side, complete, read-only snapshot comparison. Never return source
    // content; the owner-scoped lookup above is required for both revisions.
    const compareFrom = url.searchParams.get("compareFrom");
    const compareTo = url.searchParams.get("compareTo");
    if (compareFrom !== null || compareTo !== null) {
      const valid=(v:string|null)=>v!==null && /^[1-9]\d{0,8}$/.test(v);
      const baseToken=url.searchParams.get("expectedSourceVersion");
      if (!valid(compareFrom)||!valid(compareTo)||!valid(baseToken)||url.searchParams.size!==3)
        return reply(requestId,{ok:false,code:"BUILD_HISTORY_INPUT_INVALID"},400);
      if (Number(baseToken)!==currentSource.currentVersion)
        return reply(requestId,{ok:false,code:"BUILD_HISTORY_STALE",message:"The selected source changed. Refresh History."},409);
      const versions=[Number(compareFrom),Number(compareTo)];
      const snapshots=await prisma.codeProjectRevision.findMany({
        where:{projectId:project.codeProjectId,version:{in:versions}},select:{version:true,meta:true},
      });
      if (!isManagedBinaryReadCutoverEnabled() && snapshots.some(x=>hasManagedBinaryRevisionMarker(x.meta))) {
        return reply(requestId,{ok:false,code:"BUILD_HISTORY_MANAGED_READ_UNAVAILABLE"},503);
      }
      const byVersion=new Set(snapshots.map(x=>x.version));
      if (!byVersion.has(versions[0])||!byVersion.has(versions[1]))
        return reply(requestId,{ok:false,code:"BUILD_REVISION_NOT_FOUND"},404);
      const [fromWorkspace,toWorkspace]=await Promise.all(versions.map(version =>
        readOwnedBuildRevisionInspection({client:prisma,ownerId:access.userId!,
          buildProjectId:project.buildProjectId,sourceVersion:version})));
      const comparison=compareSavedVersionSnapshots(fromWorkspace,toWorkspace);
      return reply(requestId,{ok:true,fromVersion:versions[0],toVersion:versions[1],
        currentVersion:currentSource.currentVersion,comparison});
    }
    if (rawVersion !== null) {
      if (!/^[1-9]\d{0,8}$/.test(rawVersion) || url.searchParams.size !== 1)
        return reply(requestId, {ok:false, code:"BUILD_HISTORY_INPUT_INVALID"}, 400);
      const version = Number(rawVersion);
      const revision = await prisma.codeProjectRevision.findFirst({
        where: {projectId:project.codeProjectId, version},
        select: {version:true, createdAt:true, note:true, meta:true},
      });
      if (!revision) return reply(requestId, {ok:false, code:"BUILD_REVISION_NOT_FOUND"}, 404);
      if (!isManagedBinaryReadCutoverEnabled() && hasManagedBinaryRevisionMarker(revision.meta)) {
        return reply(requestId,{ok:false,code:"BUILD_HISTORY_MANAGED_READ_UNAVAILABLE"},503);
      }
      const workspace = await readOwnedBuildRevisionInspection({client:prisma,
        ownerId:access.userId,buildProjectId:project.buildProjectId,
        sourceVersion:version});
      const preview = buildRevisionFilePreview(workspace);
      return reply(requestId, {ok:true, version:revision.version, createdAt:revision.createdAt.toISOString(),
        note:revision.note, preview, currentVersion:currentSource.currentVersion, activeVersion});
    }
    const before = url.searchParams.get("beforeVersion");
    if ((before !== null && (!/^[1-9]\d{0,8}$/.test(before) || url.searchParams.size !== 1)) ||
        (before === null && url.searchParams.size !== 0))
      return reply(requestId,{ok:false,code:"BUILD_HISTORY_INPUT_INVALID"},400);
    const records = await prisma.codeProjectRevision.findMany({
      where: {projectId:project.codeProjectId,
        OR: [{note:null}, {note:{notIn:[...MANAGED_INTERNAL_HISTORY_NOTES,ORDINARY_HISTORY_RESTORE_NOTE]}}],
        ...(before === null ? {} : {version: {lt: Number(before)}})},
      orderBy:{version:"desc"}, take:51,
      select:{version:true, note:true, createdAt:true, workspaceHash:true, meta:true, settings:true},
    });
    // GET is advisory; the canonical writer independently checks
    // the exact persisted source in its transaction.
    const lane = managedBinaryWriteLane(project.buildProjectId);
    const ordinaryRestore = new Set<number>();
    const managedRestore = project.stackId === "tanstack-start-v1" && isManagedBinaryReadCutoverEnabled() &&
      lane === "general";
    let eligible = new Set<number>();
    if (project.stackId === "tanstack-start-v1") {
      const [headRevision, manifests] = await Promise.all([
        prisma.codeProjectRevision.findUnique({where:{projectId_version:{
          projectId:project.codeProjectId,version:currentSource.currentVersion}},select:{meta:true}}),
        prisma.buildManagedBinaryRevision.findMany({where:{buildProjectId:project.buildProjectId,
          sourceVersion:{in:[currentSource.currentVersion,...records.map(r=>r.version)]}},select:{sourceVersion:true,ownerId:true}}),
      ]);
      const manifestVersions = new Set(manifests.map(row=>row.sourceVersion));
      for (const target of records) {
        if (ordinaryTanstackRestoreAvailable({stackId:project.stackId,head:currentSource,
          headRevisionMeta:headRevision?.meta,target,manifestVersions})) ordinaryRestore.add(target.version);
      }
      if (managedRestore && hasManagedBinaryRevisionMarker(headRevision?.meta)) {
        const available = new Set(manifests.filter(row=>row.ownerId===access.userId).map(row=>row.sourceVersion));
        if (available.has(currentSource.currentVersion)) eligible=available;
      }
    }
    const appliedRevision=before===null?await readOwnedCurrentAgentAppliedRevision(prisma,{userId:access.userId,projectId:project.buildProjectId,sourceVersion:currentSource.currentVersion}):null;
    return reply(requestId,{ok:true, currentVersion:currentSource.currentVersion, activeVersion,appliedRevision,
      hasMore:records.length > 50,
      revisions:records.slice(0,50).map(r => ({version:r.version, verification:revisionVerificationSummary(r.meta,r.version), note:r.note, createdAt:r.createdAt.toISOString(),
        workspaceHash:r.workspaceHash?.slice(0,12) ?? null,
        restoreAvailable:ordinaryRestore.has(r.version) || (managedRestore && eligible.has(r.version) && r.version < currentSource.currentVersion &&
          hasManagedBinaryRevisionMarker(r.meta))}))});
  } catch (error) {
    if (error instanceof BuildAccessError) return reply(requestId, {ok:false,code:error.code},403);
    if (error instanceof BuildWorkspaceMutationError) return reply(requestId,{ok:false,code:"BUILD_REVISION_INVALID"},422);
    console.error("[ZoeBuild source history] read unavailable",{requestId,kind:error instanceof Error?error.name:"unknown"});
    return reply(requestId,{ok:false,code:"BUILD_HISTORY_UNAVAILABLE"},503);
  }
}

/** Switch to an existing saved snapshot without appending a duplicate history row. */
export async function POST(req: Request, ctx: Context) {
  const requestId = crypto.randomUUID();
  if (!enforceBuildMutationOrigin(req)) return reply(requestId,{ok:false,code:"BUILD_FORBIDDEN"},403);
  const sizeHeader = Number(req.headers.get("content-length") || "0");
  if (!Number.isFinite(sizeHeader) || sizeHeader > 512) return reply(requestId,{ok:false,code:"BUILD_HISTORY_INPUT_INVALID"},400);
  const raw = await req.text();
  if (Buffer.byteLength(raw,"utf8") > 512) return reply(requestId,{ok:false,code:"BUILD_HISTORY_INPUT_INVALID"},400);
  let decoded: unknown;
  try {decoded = JSON.parse(raw);} catch {return reply(requestId,{ok:false,code:"BUILD_HISTORY_INPUT_INVALID"},400);}
  const restore = parseRevisionRestoreRequest(decoded);
  if (!restore) return reply(requestId,{ok:false,code:"BUILD_HISTORY_INPUT_INVALID"},400);
  try {
    const {access, project} = await owner(req, ctx);
    if (!access.userId) return reply(requestId,{ok:false,code:"BUILD_AUTH_REQUIRED"},401);
    if (!project) return reply(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
    if (project.status === "archived") return reply(requestId,{ok:false,code:"BUILD_PROJECT_ARCHIVED"},409);
    if (!project.specification)
      return reply(requestId,{ok:false,code:"BUILD_HISTORY_STACK_UNSUPPORTED"},422);
    if (project.sourceVersion !== restore.baseVersion)
      return reply(requestId,{ok:false,code:"BUILD_HISTORY_STALE",message:"A newer version exists. Reload history before restoring."},409);
    // React/Vite history selection is an owner-authorized CAS mutation, not an AI
    // build or dependency installation. Give normal review workflows a usable
    // hourly budget while retaining a short-window burst guard against abuse.
    // Historical non-React recovery can invoke a build and retains its stricter cap.
    const hourlyLimit = project.stackId === "react-vite-v1" ? 120 : 6;
    const limits = [
      {key:`zoebuild-source-restore:${access.userId}:${project.buildProjectId}`,
        bucket:"zoebuild-source-restore",limit:hourlyLimit,window:"1 h"},
      {key:`zoebuild-source-restore-burst:${access.userId}:${project.buildProjectId}`,
        bucket:"zoebuild-source-restore-burst",limit:12,window:"1 m"},
    ] as const;
    for (const guard of limits) {
      const limited = await rateLimit(guard.key,
        {bucket:guard.bucket,limit:guard.limit,window:guard.window}).catch(() => null);
      if (!limited) return reply(requestId,{ok:false,code:"BUILD_HISTORY_UNAVAILABLE"},503);
      if (!limited.ok) {
        const retryAfterSeconds = Math.max(1,Math.ceil((limited.resetMs - Date.now()) / 1000));
        const minutes = Math.max(1,Math.ceil(retryAfterSeconds / 60));
        const response = reply(requestId,{
          ok:false,code:"BUILD_HISTORY_RATE_LIMITED",retryAfterSeconds,
          message:`Too many version switches. Try again in about ${minutes} minute${minutes === 1 ? "" : "s"}. No source changed.`,
        },429);
        response.headers.set("Retry-After",String(retryAfterSeconds));
        return response;
      }
    }
    const revision = await prisma.codeProjectRevision.findFirst({
      where:{projectId:project.codeProjectId,version:restore.restoreVersion},
      select:{snapshot:true,settings:true,meta:true,note:true},
    });
    if (!revision) return reply(requestId,{ok:false,code:"BUILD_REVISION_NOT_FOUND"},404);
    if (revision.note === ORDINARY_HISTORY_RESTORE_NOTE)
      return reply(requestId,{ok:false,code:"BUILD_HISTORY_STACK_UNSUPPORTED",message:"Internal source records cannot be selected as saved versions."},422);
    const head = await prisma.codeProjectRevision.findFirst({
      where:{projectId:project.codeProjectId,version:project.sourceVersion},
      select:{meta:true},
    });
    const marked = hasManagedBinaryRevisionMarker(revision.meta) || hasManagedBinaryRevisionMarker(head?.meta);
    const managed = await prisma.buildManagedBinaryRevision.count({where:{
      buildProjectId:project.buildProjectId,
      sourceVersion:{in:[project.sourceVersion,restore.restoreVersion]},
    }});
    if (marked || managed) {
      if (project.stackId === "tanstack-start-v1" && managed &&
          isManagedBinaryReadCutoverEnabled() && managedBinaryWriteLane(project.buildProjectId)) {
        const saved=await restoreManagedBinaryHistory(prisma,{ownerId:access.userId,
          buildProjectId:project.buildProjectId,expectedVersion:project.sourceVersion,restoreVersion:restore.restoreVersion});
        if (!saved) return reply(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
        return reply(requestId,{ok:true,sourceVersion:saved.sourceVersion,restoredFromVersion:restore.restoreVersion,
          activeVersion:restore.restoreVersion,changed:saved.changed,buildVerified:false,specificationRestored:false});
      }
      return reply(requestId,{ok:false,code:"BUILD_HISTORY_MANAGED_RESTORE_UNAVAILABLE",
        message:"Managed binary revisions cannot be restored by the legacy history writer."},409);
    }
    // Ordinary TanStack history stays on the same stack, without a build or
    // dependency installation. Historical React recovery remains separate.
    if (project.stackId === "tanstack-start-v1" && !historicalReactSourceMetadata(revision.settings, revision.meta)) {
      const saved = await restoreSavedBuildVersion(prisma, {
        ownerId:access.userId,buildProjectId:project.buildProjectId,stackId:"tanstack-start-v1",
        expectedVersion:project.sourceVersion,restoreVersion:restore.restoreVersion,
      });
      if (!saved) return reply(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
      return reply(requestId,{ok:true,sourceVersion:saved.sourceVersion,restoredFromVersion:restore.restoreVersion,
        activeVersion:restore.restoreVersion,changed:saved.changed,buildVerified:false,specificationRestored:saved.specificationRestored});
    }
    const workspace = parseBuildWorkspaceMutation(revision.snapshot);
    if (project.stackId !== "react-vite-v1") {
      if (!historicalReactSourceMetadata(revision.settings, revision.meta))
        return reply(requestId,{ok:false,code:"BUILD_HISTORY_STACK_UNSUPPORTED",
          message:"This revision does not contain a registered React/Vite source manifest."},422);
      const specification = historicReactRecoverySpecification(project.title);
      const verification = await verifyZoeReactCandidateAtRunner({
        userId:access.userId,buildProjectId:project.buildProjectId,
        workspace,edits:[],specification,sourceVersion:project.sourceVersion,
        sourceKind:"saved",correlationId:requestId,
      });
      if (verification.state !== "passed")
        return reply(requestId,{ok:false,code:"BUILD_RESTORE_BUILD_NOT_VERIFIED",
          message:"The historical React revision did not compile. Nothing was restored.",verification},409);
      const saved = await restoreHistoricalReactRevision(prisma, {
        ownerId: access.userId, buildProjectId: project.buildProjectId,
        expectedVersion: project.sourceVersion, restoreVersion: restore.restoreVersion,
        snapshot: revision.snapshot, revisionSettings: revision.settings, revisionMeta: revision.meta,
      });
      if (!saved) return reply(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
      return reply(requestId,{ok:true,sourceVersion:saved.sourceVersion,
        restoredFromVersion:restore.restoreVersion,activeVersion:restore.restoreVersion,changed:saved.changed});
    }
    // V1 through the latest React version: activate the exact persisted source
    // and dependency settings as NEW current revision. Do not gate user-owned
    // history on today's runner/dependencies; verification is a separate action.
    const saved = await restoreSavedReactVersion(prisma, {
      ownerId: access.userId, buildProjectId: project.buildProjectId,
      expectedVersion: project.sourceVersion, restoreVersion: restore.restoreVersion,
    });
    if (!saved) return reply(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
    return reply(requestId,{ok:true,sourceVersion:saved.sourceVersion,
      restoredFromVersion:restore.restoreVersion,activeVersion:restore.restoreVersion,changed:saved.changed,
      buildVerified:false,specificationRestored:saved.specificationRestored});
  } catch (error) {
    if (error instanceof ManagedBinaryRevisionError) return reply(requestId,{ok:false,code:"BUILD_HISTORY_MANAGED_RESTORE_UNAVAILABLE",
      message:"This managed revision could not be restored safely. No source was changed."},409);
    if (error instanceof SavedReactRestoreError) {
      const messages = {
        BUILD_HISTORY_STALE: "A newer source version or active operation exists. Reload and retry.",
        BUILD_HISTORY_STACK_UNSUPPORTED: "The saved version is not eligible for an exact same-stack restore. No source was changed.",
        BUILD_RESTORE_NO_CHANGE: "The selected version already matches the currently saved source and settings.",
        BUILD_HISTORY_SPEC_UNAVAILABLE: "This revision requires a different project capability configuration. Its runtime settings cannot be safely restored.",
      } as const;
      return reply(requestId,{ok:false,code:error.code,message:messages[error.code]},
        error.code === "BUILD_HISTORY_STACK_UNSUPPORTED" ? 422 : 409);
    }
    if (error instanceof HistoricalReactRestoreError)
      return reply(requestId,{ok:false,code:error.code,
        message:"This historical revision cannot be safely restored without further cleanup."},
        error.code === "BUILD_HISTORY_STACK_UNSUPPORTED" ? 422 : 409);
    if (error instanceof BuildSourceConflictError)
      return reply(requestId,{ok:false,code:error.code,message:"A newer version exists. Reload before restoring."},409);
    if (error instanceof BuildAccessError) return reply(requestId,{ok:false,code:error.code},403);
    if (error instanceof BuildWorkspaceMutationError)
      return reply(requestId,{ok:false,code:"BUILD_REVISION_INVALID",message:"This revision cannot be safely restored."},422);
    console.error("[ZoeBuild source history] restore unavailable",{requestId,kind:error instanceof Error?error.name:"unknown"});
    return reply(requestId,{ok:false,code:"BUILD_HISTORY_UNAVAILABLE"},503);
  }
}

/** Delete one non-active, unreferenced snapshot. Never renumber the remaining versions. */
export async function DELETE(req: Request, ctx: Context) {
  const requestId = crypto.randomUUID();
  if (!enforceBuildMutationOrigin(req)) return reply(requestId,{ok:false,code:"BUILD_FORBIDDEN"},403);
  const url = new URL(req.url);
  const rawVersion = url.searchParams.get("version");
  if (!rawVersion || !/^[1-9]\d{0,8}$/.test(rawVersion) || url.searchParams.size !== 1)
    return reply(requestId,{ok:false,code:"BUILD_HISTORY_INPUT_INVALID"},400);
  if (Number(req.headers.get("content-length") || "0") > 256)
    return reply(requestId,{ok:false,code:"BUILD_HISTORY_INPUT_INVALID"},400);
  const raw = await req.text();
  if (Buffer.byteLength(raw,"utf8") > 256) return reply(requestId,{ok:false,code:"BUILD_HISTORY_INPUT_INVALID"},400);
  let payload: unknown;
  try {payload=JSON.parse(raw);} catch {return reply(requestId,{ok:false,code:"BUILD_HISTORY_INPUT_INVALID"},400);}
  const version = Number(rawVersion);
  if (!payload || typeof payload!=="object" || Array.isArray(payload) ||
      Object.keys(payload).length!==2 ||
      (payload as {confirmVersion?:unknown}).confirmVersion!==version ||
      !Number.isSafeInteger((payload as {expectedSourceVersion?:unknown}).expectedSourceVersion))
    return reply(requestId,{ok:false,code:"BUILD_HISTORY_INPUT_INVALID"},400);
  const expectedVersion = (payload as {expectedSourceVersion:number}).expectedSourceVersion;
  try {
    const {access,project} = await owner(req,ctx);
    if (!access.userId) return reply(requestId,{ok:false,code:"BUILD_AUTH_REQUIRED"},401);
    if (!project) return reply(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
    if (project.status==="archived") return reply(requestId,{ok:false,code:"BUILD_PROJECT_ARCHIVED"},409);
    const limited=await rateLimit(`zoebuild-history-delete:${access.userId}:${project.buildProjectId}`,
      {bucket:"zoebuild-history-delete",limit:8,window:"1 h"}).catch(()=>null);
    if (!limited) return reply(requestId,{ok:false,code:"BUILD_HISTORY_UNAVAILABLE"},503);
    if (!limited.ok) return reply(requestId,{ok:false,code:"BUILD_HISTORY_RATE_LIMITED"},429);
    const result=await prisma.$transaction(async tx => {
      const owned=await tx.buildProject.findFirst({
        where:{id:project.buildProjectId,status:{not:"archived"},codeProject:{ownerId:access.userId!,archivedAt:null}},
        select:{codeProjectId:true,codeProject:{select:{currentVersion:true,meta:true}}},
      });
      if (!owned) return "missing" as const;
      if (owned.codeProject.currentVersion!==expectedVersion) return "stale" as const;
      // Active or source-head versions must remain recoverable.
      if (version===activeSavedHistoryVersion(expectedVersion,owned.codeProject.meta) || version===expectedVersion)
        return "protected" as const;
      const revisions=await tx.codeProjectRevision.count({where:{projectId:owned.codeProjectId}});
      if (revisions<=1) return "protected" as const;
      // Builds, deployments and compiled artifacts are audit/publishing references.
      const [run,deployment,artifact]=await Promise.all([
        tx.buildRun.findFirst({where:{buildProjectId:project.buildProjectId,sourceVersion:version},select:{id:true}}),
        tx.buildDeployment.findFirst({where:{buildProjectId:project.buildProjectId,sourceVersion:version},select:{id:true}}),
        tx.buildArtifact.findFirst({where:{buildProjectId:project.buildProjectId,sourceVersion:version},select:{id:true}}),
      ]);
      if (run || deployment || artifact) return "protected" as const;
      const revisionMetadata=await tx.codeProjectRevision.findUnique({
        where:{projectId_version:{projectId:owned.codeProjectId,version}},select:{meta:true,note:true},
      });
      if (revisionMetadata?.note === ORDINARY_HISTORY_RESTORE_NOTE || hasManagedBinaryRevisionMarker(revisionMetadata?.meta)) return "protected" as const;
      // A managed manifest is an immutable revision binding. Do not delete
      // only the source row while leaving the R2 manifest dangling.
      const managed=await tx.buildManagedBinaryRevision.findUnique({
        where:{buildProjectId_sourceVersion:{buildProjectId:project.buildProjectId,sourceVersion:version}},
        select:{ownerId:true},
      });
      if (managed) return "protected" as const;
      const deleted=await tx.codeProjectRevision.deleteMany({where:{projectId:owned.codeProjectId,version}});
      return deleted.count===1 ? "deleted" as const : "missing" as const;
    },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
    if (result==="deleted") return reply(requestId,{ok:true,deleted:true,version});
    if (result==="missing") return reply(requestId,{ok:false,code:"BUILD_REVISION_NOT_FOUND",message:"Version not found."},404);
    if (result==="stale") return reply(requestId,{ok:false,code:"BUILD_HISTORY_STALE",message:"The project changed. Reload History before deleting a version."},409);
    return reply(requestId,{ok:false,code:"BUILD_HISTORY_DELETE_PROTECTED",message:"This version is current, the last recovery snapshot, or referenced by a build or deployment. It cannot be deleted."},409);
  } catch (error) {
    if (error instanceof BuildAccessError) return reply(requestId,{ok:false,code:error.code},403);
    console.error("[ZoeBuild source history] delete unavailable",{requestId,kind:error instanceof Error?error.name:"unknown"});
    return reply(requestId,{ok:false,code:"BUILD_HISTORY_UNAVAILABLE",message:"Version deletion could not be verified. No deletion was confirmed."},503);
  }
}
