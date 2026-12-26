import {inspectProjectCompatibility} from "@zoeskoul/build-preparation";
import {pathOf} from "@zoeskoul/learner-workspace/ide/fsTree";
import {resolveVerificationPolicy} from "@/lib/build/operationVerificationPolicy";
import { readBoundedRequestBody } from "@/lib/commerce/readBoundedRequestBody";
import { NextResponse } from "next/server";
import { ManagedBinaryCapacityRequired } from "@/lib/build/managedBinaryResource";

import {
  BuildAccessError,
  assertAuthenticatedBuildUser,
  BuildSourceConflictError,
  BuildSourceInputError,
  saveBuildProjectSourceCommand,
} from "@zoeskoul/build-application";

import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import {
  BuildWorkspaceMutationError,
  parseBuildWorkspaceMutation,
} from "@/lib/build/buildWorkspaceMutation";
import type {VerifiedRetainedBinaryBase} from "@/lib/build/resolveRetainedBinarySource";
import { createPrismaBuildProjectSourceWriter } from "@/lib/build/saveBuildProjectSource";
import { prisma } from "@zoeskoul/platform-server/prisma";
import { exceedsContentLength } from "@zoeskoul/platform-server/http";
import { enforceBuildMutationOrigin } from "@/lib/server/enforceBuildMutationOrigin";
import { rateLimit } from "@zoeskoul/platform-server/security/ratelimit";
import { BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES } from "@zoeskoul/build-executor-contracts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Source-save ingress shares the same cap as Runner and detached Worker frames.
const MAX_BUILD_SOURCE_BODY_BYTES = BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES;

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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

async function readBoundedJson(req: Request, maxBytes: number): Promise<
  | { ok: true; value: unknown }
  | { ok: false; tooLarge: boolean }
> {
  if (!req.body) return { ok: true, value: null };
  try {
    // The route already checks Content-Length before authentication.
    const bytes = await readBoundedRequestBody(req, maxBytes, { ignoreContentLength: true });
    if (bytes === null) return { ok: false, tooLarge: true };
    return { ok: true, value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) };
  } catch {
    return { ok: true, value: null };
  }
}

export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ buildProjectId: string }> },
) {
  const requestId = crypto.randomUUID();

  if (!enforceBuildMutationOrigin(req)) {
    return json(
      requestId,
      { ok: false, code: "BUILD_FORBIDDEN", message: "Forbidden." },
      403,
    );
  }

  if (exceedsContentLength(req, MAX_BUILD_SOURCE_BODY_BYTES)) {
    return json(
      requestId,
      {
        ok: false,
        code: "BUILD_REQUEST_TOO_LARGE",
        message: "Workspace payload is too large.",
      },
      413,
    );
  }

  let access: Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>;
  try { access = await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true}); }
  catch { return json(requestId,{ok:false,code:"BUILD_SERVICE_UNAVAILABLE",message:"Service unavailable."},503); }
  const userId = access.userId ?? "";
  if (!userId) {
    return json(
      requestId,
      { ok: false, code: "BUILD_AUTH_REQUIRED", message: "Unauthorized." },
      401,
    );
  }

  const { buildProjectId } = await ctx.params;
  const limited = await rateLimit(
    `zoebuild-source-save:${userId}:${buildProjectId}`,
    {
      bucket: "zoebuild-source-save",
      limit: 240,
      window: "1 h",
    },
  ).catch((error) => {
    console.error("[/api/build/projects/:buildProjectId/source] rate limit unavailable", {
      requestId,
      buildProjectId,
      error,
    });
    return null;
  });

  if (!limited) {
    return json(
      requestId,
      {
        ok: false,
        code: "BUILD_SERVICE_UNAVAILABLE",
        message: "Service unavailable.",
      },
      503,
    );
  }

  if (!limited.ok) {
    const response = json(
      requestId,
      {
        ok: false,
        code: "BUILD_RATE_LIMITED",
        message: "Too many source-save requests.",
      },
      429,
    );
    response.headers.set(
      "Retry-After",
      String(Math.max(1, Math.ceil((limited.resetMs - Date.now()) / 1000))),
    );
    return response;
  }

  const parsedBody = await readBoundedJson(req, MAX_BUILD_SOURCE_BODY_BYTES);
  if (!parsedBody.ok) {
    return json(requestId, {
      ok: false,
      code: "BUILD_REQUEST_TOO_LARGE",
      message: "Workspace payload is too large.",
    }, 413);
  }
  const body = asRecord(parsedBody.value);
  if (!body) {
    return json(
      requestId,
      {
        ok: false,
        code: "BUILD_SOURCE_INVALID",
        message: "Invalid JSON request.",
      },
      400,
    );
  }

  try {
    const baseVersion = body.baseVersion;
    if (!Number.isInteger(baseVersion) || Number(baseVersion) < 1) {
      throw new BuildSourceInputError(
        "baseVersion must be a positive integer.",
      );
    }

    // The retained-binary transport is only an input encoding, never another writer.
    let workspaceValue=body.workspace;
    let retainedBinaryBase:VerifiedRetainedBinaryBase|undefined;
    if(body.workspaceTransport!==undefined||body.retainedBinaries!==undefined){
      const {resolveRetainedBinarySource}=await import("@/lib/build/resolveRetainedBinarySource");
      const resolved=await resolveRetainedBinarySource({client:prisma,ownerId:assertAuthenticatedBuildUser(access),buildProjectId,baseVersion:Number(baseVersion),body});
      if(!resolved)return json(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND",message:"Project not found."},404);
      workspaceValue=resolved.workspace;retainedBinaryBase=resolved.verifiedBase;
    }
    const workspace = parseBuildWorkspaceMutation(workspaceValue,retainedBinaryBase?.references);
    const references=Array.from(retainedBinaryBase?.references??[],([nodeId,ref])=>({...ref,nodeId,path:pathOf(workspace.nodes,nodeId)}));
    const compatibility=inspectProjectCompatibility(workspace,Number(baseVersion)+1,"tanstack-start-v1",references);
    const result = await saveBuildProjectSourceCommand({
      access,
      buildProjectId,
      baseVersion: Number(baseVersion),
      workspace,
      writer: createPrismaBuildProjectSourceWriter(prisma,{...(access.supportActor?{supportActor:access.supportActor}:{}),...(retainedBinaryBase?{retainedBinaryBase}:{})}),
      clientInstanceId:
        typeof body.clientInstanceId === "string"
          ? body.clientInstanceId
          : null,
      clientDraftUpdatedAt:
        typeof body.clientDraftUpdatedAt === "string"
          ? body.clientDraftUpdatedAt
          : null,
    });

    if (!result) {
      return json(
        requestId,
        {
          ok: false,
          code: "BUILD_PROJECT_NOT_FOUND",
          message: "Project not found.",
        },
        404,
      );
    }

    return json(requestId, {
      ok: true,
      source: result,
      compatibility,
      verification:resolveVerificationPolicy({boundary:"draft",sourceVersion:result.sourceVersion}),
    });
  } catch (error) {
    if (error instanceof BuildWorkspaceMutationError) {
      return json(
        requestId,
        {
          ok: false,
          code: error.code,
          message: "Invalid workspace.",
          issues: [...error.issues],
        },
        400,
      );
    }

    if (error instanceof ManagedBinaryCapacityRequired) {
      return json(requestId,{ok:false,code:"RESOURCE_CAPACITY_REQUIRED",resource:"build_managed_binary_bytes",
        message:error.message,shortfall:error.shortfall,capacity:error.capacity},422);
    }

    if (error instanceof BuildSourceInputError) {
      return json(
        requestId,
        {
          ok: false,
          code: error.code,
          message: error.message,
        },
        400,
      );
    }

    if (error instanceof BuildSourceConflictError) {
      return json(
        requestId,
        {
          ok: false,
          code: error.code,
          message: error.message,
          conflict: error.conflict,
        },
        409,
      );
    }

    if (error instanceof BuildAccessError) {
      return json(
        requestId,
        {
          ok: false,
          code: error.code,
          message: error.message,
        },
        error.code === "BUILD_AUTH_REQUIRED" ? 401 : 403,
      );
    }

    console.error("[/api/build/projects/:buildProjectId/source] save failed", {
      requestId,
      buildProjectId,
      userId,
      kind:error instanceof Error ? error.name : "unknown",
    });

    return json(
      requestId,
      {
        ok: false,
        code: "BUILD_SOURCE_SAVE_FAILED",
        message: "Source could not be saved.",
      },
      500,
    );
  }
}
