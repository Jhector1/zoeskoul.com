import {parseProjectMetadataChange,updateOwnedProjectMetadata} from "@/lib/build/projectManagementMetadata";
import { NextResponse } from "next/server";
import { enforceSameOriginPost } from "@zoeskoul/platform-server/http";
import { rateLimit } from "@zoeskoul/platform-server/security/ratelimit";
import { BuildProjectDeleteBlockedError } from "@/lib/build/deleteOwnedBuildProject";
import { requestOwnedProjectDeletion, readOwnedProjectDeletion } from "@/lib/build/projectDeletionCommand";

import {
  BuildAccessError,
  BuildProjectDefinitionError,
  getBuildProjectCommand,
} from "@zoeskoul/build-application";

import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { createPrismaBuildProjectReader } from "@/lib/build/readBuildProjects";
import { prisma } from "@zoeskoul/platform-server/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function json(
  requestId: string,
  body: Record<string, unknown>,
  status = 200,
) {
  const response = NextResponse.json({ ...body, requestId }, { status });
  response.headers.set("Cache-Control", "no-store, max-age=0");
  response.headers.set("X-Request-Id", requestId);
  return response;
}

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ buildProjectId: string }> },
) {
  const requestId = crypto.randomUUID();
  const access = await loadCurrentBuildAccessSnapshot();

  if (!access.userId) {
    return json(
      requestId,
      { ok: false, code: "BUILD_AUTH_REQUIRED", message: "Unauthorized." },
      401,
    );
  }

  const { buildProjectId } = await ctx.params;

  try {
    if(new URL(_req.url).searchParams.get("deletionStatus")==="1"){
      const pending=await readOwnedProjectDeletion(prisma,access.userId,buildProjectId);
      return pending?json(requestId,{ok:true,...pending}):json(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
    }
    // Explicit projection; existing FullIDE clients continue to receive their
    // normal hydrated snapshot until their reference-aware adapter is enabled.
    if(new URL(_req.url).searchParams.get("editorReferences")==="1"){
      const project=await getBuildProjectCommand({access,buildProjectId,reader:createPrismaBuildProjectReader(prisma,{metadataOnly:true})});
      if(!project||project.status==="archived")return json(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
      const {readOwnedEditorReferenceWorkspace}=await import("@/lib/build/prismaManagedBinaryRead");
      const editor=await readOwnedEditorReferenceWorkspace({client:prisma,ownerId:access.userId,buildProjectId,sourceVersion:project.sourceVersion});
      return json(requestId,{ok:true,project,editor});
    }
    const project = await getBuildProjectCommand({
      access,
      buildProjectId,
      reader: createPrismaBuildProjectReader(prisma,{allowUncommitted:true}),
    });

    if (!project) {
      return json(
        requestId,
        { ok: false, code: "BUILD_PROJECT_NOT_FOUND", message: "Project not found." },
        404,
      );
    }

    return json(requestId, { ok: true, project });
  } catch (error) {
    if (error instanceof BuildAccessError) {
      return json(
        requestId,
        { ok: false, code: error.code, message: error.message },
        error.code === "BUILD_AUTH_REQUIRED" ? 401 : 403,
      );
    }

    if (error instanceof BuildProjectDefinitionError) {
      return json(
        requestId,
        { ok: false, code: error.code, message: error.message },
        400,
      );
    }

    console.error("[/api/build/projects/:buildProjectId] read failed", {
      requestId,
      buildProjectId,
      userId: access.userId,
      error,
    });

    return json(
      requestId,
      { ok: false, code: "BUILD_READ_FAILED", message: "Project could not be loaded." },
      500,
    );
  }
}

/** Owner-only metadata edit; never modifies application source or storage. */
export async function PATCH(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
  const requestId=crypto.randomUUID();
  if(!enforceSameOriginPost(req))return json(requestId,{ok:false,code:"BUILD_FORBIDDEN"},403);
  try{
    const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
    if(!access.userId)return json(requestId,{ok:false,code:"BUILD_AUTH_REQUIRED"},401);
    const {buildProjectId}=await ctx.params;
    const limited=await rateLimit(`zoebuild-project-metadata:${access.userId}:${buildProjectId}`,{bucket:"zoebuild-project-metadata",limit:30,window:"1 h"}).catch(()=>null);
    if(!limited)return json(requestId,{ok:false,code:"BUILD_SERVICE_UNAVAILABLE"},503);
    if(!limited.ok)return json(requestId,{ok:false,code:"BUILD_RATE_LIMITED"},429);
    const declared=req.headers.get("content-length");
    if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>16384))return json(requestId,{ok:false,code:"BUILD_METADATA_INVALID"},400);
    let change:ReturnType<typeof parseProjectMetadataChange>=null;
    // Bound streamed input independently of Content-Length.
    const reader=req.body?.getReader();
    if(!reader)return json(requestId,{ok:false,code:"BUILD_METADATA_INVALID"},400);
    try{
      let size=0;const chunks:Uint8Array[]=[];
      while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>16384)throw Error("too large");chunks.push(value);}
      change=parseProjectMetadataChange(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    }catch{}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
    if(!change)return json(requestId,{ok:false,code:"BUILD_METADATA_INVALID"},400);
    const state=await updateOwnedProjectMetadata(prisma,{ownerId:access.userId,buildProjectId,...change});
    if(state==="not-found")return json(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
    if(state!=="updated")return json(requestId,{ok:false,code:state==="busy"?"BUILD_PROJECT_BUSY":"BUILD_METADATA_CONFLICT",message:state==="busy"?"Project work is active. Try again after it finishes.":"Project details changed. Refresh before editing again."},409);
    return json(requestId,{ok:true,projectId:buildProjectId,...change.next});
  }catch{return json(requestId,{ok:false,code:"BUILD_METADATA_UNAVAILABLE",message:"Project details could not be confirmed. Refresh before retrying."},503);}
}

/** Destructive owner action. Never accepts a project ID or authority from the request body. */
export async function DELETE(
  req: Request,
  ctx: { params: Promise<{ buildProjectId: string }> },
) {
  const requestId = crypto.randomUUID();
  if (!enforceSameOriginPost(req)) {
    return json(requestId, { ok: false, code: "BUILD_FORBIDDEN" }, 403);
  }
  const access = await loadCurrentBuildAccessSnapshot(req, { requireAuthority: true });
  if (!access.userId) {
    return json(requestId, { ok: false, code: "BUILD_AUTH_REQUIRED" }, 401);
  }
  const { buildProjectId } = await ctx.params;
  const limited = await rateLimit(`zoebuild-project-delete:${access.userId}:${buildProjectId}`, {
    bucket: "zoebuild-project-delete", limit: 6, window: "1 h",
  }).catch(() => null);
  if (!limited) return json(requestId, { ok: false, code: "BUILD_SERVICE_UNAVAILABLE" }, 503);
  if (!limited.ok) return json(requestId, { ok: false, code: "BUILD_RATE_LIMITED" }, 429);
  if (Number(req.headers.get("content-length") || "0") > 1024) {
    return json(requestId, { ok: false, code: "BUILD_DELETE_INVALID" }, 400);
  }
  let payload: unknown;
  try {
    const raw = await req.text();
    if (Buffer.byteLength(raw, "utf8") > 1024) throw new Error("invalid");
    payload = JSON.parse(raw);
  } catch {
    return json(requestId, { ok: false, code: "BUILD_DELETE_INVALID" }, 400);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).length !== 1 ||
      typeof (payload as { confirmTitle?: unknown }).confirmTitle !== "string") {
    return json(requestId, { ok: false, code: "BUILD_DELETE_INVALID" }, 400);
  }
  try {
    const status=await requestOwnedProjectDeletion(prisma,{ownerId:access.userId,buildProjectId,
      expectedTitle:(payload as {confirmTitle:string}).confirmTitle});
    if(status==="not-found")return json(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
    if(status==="title-mismatch")return json(requestId,{ok:false,code:"BUILD_DELETE_TITLE_MISMATCH"},409);
    return json(requestId,{ok:true,deleted:false,state:"retiring",message:"Deletion has been queued. You may close this page."},202);
  } catch (error) {
    if (error instanceof BuildProjectDeleteBlockedError) {
      const messages = {
        BUILD_DELETE_ORDERS_PRESENT: "This store has recorded orders. Project deletion requires a separate financial-record retention process.",
        BUILD_DELETE_EXTERNAL_CONNECTIONS: "Disconnect and reconcile external commerce providers before deleting this project.",
        BUILD_DELETE_EXTERNAL_RESOURCES: "External resources or published deployments require verified cleanup before project deletion.",
        BUILD_DELETE_ACTIVE_WORK: "This project has an active build or deployment. Retry after it completes.",
      } as const;
      return json(requestId, { ok: false, code: error.code, message: messages[error.code] }, 409);
    }
    console.error("[ZoeBuild project deletion] admission failed", {requestId,buildProjectId,kind:error instanceof Error?error.name:"unknown"});
    return json(requestId,{ok:false,code:"BUILD_DELETE_PREFLIGHT_UNAVAILABLE",message:"Deletion could not be confirmed. Refresh your projects to check its status before retrying."},503);
  }
}
