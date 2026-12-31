import {billingDenial,billingFailureReason,generationDenial} from "@/lib/build/zoeBillingDiagnostic";
import { ZoeBuildPaidEditSelectionError } from "@/lib/build/firstReviewedPaidEditModelV12J16B";
import {WorkflowUnavailable} from "@zoeskoul/ai-client/workflow";
import { admitV1FreeWebsitePlanning,authorizeV1FreeTextOperation } from "@/lib/billing/v1FreeWebsitePlanningAdmission";
import { isAiCreditShortage } from "@/lib/billing/creditShortage";
import type { GenerationFundingScope } from "@/lib/build/generationFundingIdentity";
import { checkV1Feature } from "@/lib/billing/v1FeatureAccess";
import { NextResponse } from "next/server";

import {
  BuildAiPlanningError,
} from "@zoeskoul/build-ai";
import {
  AiJsonUnsupportedModalityError,
} from "@zoeskoul/ai-json";
import {
  BuildAccessError,
  assertCanGenerateBuildWithAi,
} from "@zoeskoul/build-application";

import {
  BuildPlanRequestError,
  parseBuildPlanFormData,
} from "@/lib/build/buildPlanMedia";
import {
  ZoeBuildAiConfigurationError,
} from "@/lib/build/createZoeBuildAiPlanner";
import {
  planCostAwareZoeBuildProject,
} from "@/lib/build/costAwareZoeBuildPlanning";
import {
  loadCurrentBuildAccessSnapshot,
} from "@/lib/build/currentBuildAccess";
import { createRequiredZoeBuildPlanningMetering } from "@/lib/build/serverOwnedZoeBuildMetering";
import { requireZoeAiBillingOperationId, ZOE_AI_OPERATION_HEADER, ZoeAiOperationIdentityError } from "@/lib/build/aiBillingOperationIdentity";
import {
  enforceSameOriginPost,
  exceedsContentLength,
} from "@zoeskoul/platform-server/http";
import {
  rateLimit,
} from "@zoeskoul/platform-server/security/ratelimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BUILD_PLAN_BODY_BYTES = 14 * 1024 * 1024;

function json(
  requestId: string,
  body: Record<string, unknown>,
  status = 200,
) {
  const response = NextResponse.json(
    { ...body, requestId },
    { status },
  );
  response.headers.set(
    "Cache-Control",
    "no-store, max-age=0",
  );
  response.headers.set("X-Request-Id", requestId);
  return response;
}

function retryAfterResponse(
  requestId: string,
  resetMs: number,
) {
  const response = json(
    requestId,
    {
      ok: false,
      code: "BUILD_RATE_LIMITED",
      message: "Too many AI planning requests.",
    },
    429,
  );

  response.headers.set(
    "Retry-After",
    String(
      Math.max(
        1,
        Math.ceil((resetMs - Date.now()) / 1000),
      ),
    ),
  );
  return response;
}

export async function POST(req: Request) {
  const requestId = crypto.randomUUID();

  if (!enforceSameOriginPost(req)) {
    return json(
      requestId,
      {
        ok: false,
        code: "BUILD_FORBIDDEN",
        message: "Forbidden.",
      },
      403,
    );
  }

  if (
    exceedsContentLength(req, MAX_BUILD_PLAN_BODY_BYTES)
  ) {
    return json(
      requestId,
      {
        ok: false,
        code: "BUILD_REQUEST_TOO_LARGE",
        message: "AI planning request is too large.",
      },
      413,
    );
  }

  let access: Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>;
  try { access = await loadCurrentBuildAccessSnapshot(req, {requireAuthority:true}); }
  catch { return json(requestId,{ok:false,code:"SESSION_AUTHORITY_UNAVAILABLE"},503); }

  let userId: string;
  let fundingScope: GenerationFundingScope | undefined;
  const freeFunding = Boolean(access.userId) && access.entitlements.length===0;

  try {
    if (freeFunding && access.userId) {
      userId = access.userId;
    } else {
      userId = assertCanGenerateBuildWithAi(access);
    }
  } catch (error) {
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
    throw error;
  }

  if (!freeFunding) {
    const paidDenial = await checkV1Feature(userId,"website");
    if (paidDenial) return json(requestId,{ok:false,code:paidDenial.code},paidDenial.status);
  }

  const limited = await rateLimit(
    `zoebuild-ai-plan:${userId}`,
    {
      bucket: "zoebuild-ai-plan",
      limit: 24,
      window: "1 h",
    },
  ).catch((error) => {
    console.error(
      "[/api/build/plan] rate limit unavailable",
      { requestId, error },
    );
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
    return retryAfterResponse(
      requestId,
      limited.resetMs,
    );
  }

  try {
    if (freeFunding) {
      // Revalidate the authoritative identity before evaluating Free funding.
      // Never convert an ordinary missing entitlement into a Free grant.
      let fresh: Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>;
      try { fresh = await loadCurrentBuildAccessSnapshot(req, {requireAuthority:true}); }
      catch { return json(requestId,{ok:false,code:"SESSION_AUTHORITY_UNAVAILABLE"},503); }
      if (fresh.userId !== userId) return json(requestId,{ok:false,code:"BUILD_AUTH_REQUIRED"},401);
      const admission = await admitV1FreeWebsitePlanning(fresh);
      if (admission.kind === "denied") return json(requestId,{ok:false,code:admission.code,message:generationDenial(admission.code)},admission.status);
      fundingScope = admission.fundingScope;
    }
    // Both funding lanes use the same required meter and provider path.
    const requiredMetering = true;
    const meteringOperationId = requiredMetering
      ? requireZoeAiBillingOperationId({
          supplied: req.headers.get(ZOE_AI_OPERATION_HEADER), purpose: "plan",
        })
      : requestId;
    let form: FormData;

    try {
      form = await req.formData();
    } catch {
      return json(
        requestId,
        {
          ok: false,
          code: "BUILD_AI_REQUEST_INVALID",
          message: "Expected a multipart planning request.",
        },
        400,
      );
    }

    const input = await parseBuildPlanFormData(form);

    const {
      plan,
      routing,
    } = await planCostAwareZoeBuildProject({
      signal:req.signal,
      authorize:async()=>{
        const current=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
        if(current.userId!==userId)throw Error("PLAN_AUTHORITY_CHANGED");
        if(freeFunding){
          if((await authorizeV1FreeTextOperation(current,"plan")).kind!=="authorized")throw Error("PLAN_AUTHORITY_CHANGED");
        }else if(assertCanGenerateBuildWithAi(current)!==userId||await checkV1Feature(userId,"website")){
          throw Error("PLAN_AUTHORITY_CHANGED");
        }
      },
      prompt: input.prompt,
      media: input.media,
      ...(requiredMetering ? {
        metering: createRequiredZoeBuildPlanningMetering({
          userId, operationId: meteringOperationId,
          ...(fundingScope ? {fundingScope} : {}),
        }),
      } : {}),
    });

    return json(requestId, {
      ok: true,
      plan,
      routing,
    });
  } catch (error) {
    if(error instanceof WorkflowUnavailable||error instanceof Error&&error.message==="ZOEAI_CONFIGURATION_REQUIRED")
      return json(requestId,{ok:false,code:"BUILD_AI_SERVICE_UNAVAILABLE",message:"Planning is temporarily unavailable."},503);
    if(error instanceof Error&&error.message==="PLAN_AUTHORITY_CHANGED"||error instanceof BuildAccessError)
      return json(requestId,{ok:false,code:"BUILD_AI_ACCESS_CHANGED"},403);
    if (isAiCreditShortage(error)) {
      return json(requestId,{ok:false,code:"INSUFFICIENT_CREDITS",message:"Insufficient AI credits for this request."},402);
    }
    const refusal=billingDenial(error);
    if (refusal) {
      console.warn("[ZoeBuild planning admission]",{requestId,reason:billingFailureReason(error)});
      return json(requestId,{ok:false,...refusal},503);
    }
    if (error instanceof ZoeBuildPaidEditSelectionError) {
      return json(requestId,{ok:false,code:"BUILD_AI_BILLING_NOT_READY",message:"Local text generation admission could not be verified."},503);
    }
    if (error instanceof ZoeAiOperationIdentityError) {
      return json(requestId, {ok:false, code:error.code, message:"A new AI attempt identifier is required."}, 400);
    }
    if (error instanceof ZoeBuildAiConfigurationError) {
      return json(
        requestId,
        {
          ok: false,
          code: error.code,
          message: "ZoeBuild AI is not configured.",
        },
        503,
      );
    }

    if (error instanceof BuildPlanRequestError) {
      return json(
        requestId,
        {
          ok: false,
          code: error.code,
          message: error.message,
        },
        error.code === "BUILD_AI_MEDIA_TOO_LARGE"
          ? 413
          : error.code === "BUILD_AI_MEDIA_UNSUPPORTED"
            ? 415
            : 400,
      );
    }

    if (error instanceof AiJsonUnsupportedModalityError) {
      return json(
        requestId,
        {
          ok: false,
          code: error.code,
          message:
            `The configured AI model does not support ${error.kind} input.`,
        },
        415,
      );
    }

    if (error instanceof BuildAiPlanningError) {
      if (error.code === "BUILD_AI_STACK_INCOMPATIBLE") {
        return json(requestId, {
          ok: false, code: "BUILD_ARCHITECTURE_UNSUPPORTED",
          message: "The requested architecture needs capabilities that the current ZoeBuild runtime cannot satisfy. " + error.issues.join(" "),
        }, 422);
      }
      return json(
        requestId,
        {
          ok: false,
          code: error.code,
          message: error.message,
        },
        error.code === "BUILD_AI_PROMPT_INVALID" ? 400 : 502,
      );
    }

    console.error("[/api/build/plan] failed", {
      requestId,
      userId,
      error,
    });

    return json(
      requestId,
      {
        ok: false,
        code: "BUILD_AI_PLAN_FAILED",
        message: "Zoé could not create a build plan.",
      },
      502,
    );
  }
}
