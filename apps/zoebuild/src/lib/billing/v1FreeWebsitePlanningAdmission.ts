import "server-only";
import type { BuildAccessSnapshot } from "@zoeskoul/build-application";
import { readBuilderCapabilityRevision, resolveBuilderCapability } from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import { prisma } from "@zoeskoul/platform-server/prisma";
import { readBuilderFreeMonth } from "@zoeskoul/platform-server/ai-credits/ledger";
import {localProjectTextScope,resolveLocalProjectTextPolicy} from "../build/v1LocalProjectTextBilling";
import { assertZoeProductionBillingReady } from "../build/zoeProductionBillingGate";
import { V1_FREE_FAST_MODEL } from "./v1PlanCapabilityPolicy";

export type FreeTextOperation = "plan" | "intent" | "answer" | "edit";

export type FreeWebsitePlanningAdmission =
  | Readonly<{ kind: "metered"; fundingScope: "free_generation" }>
  | Readonly<{ kind: "denied"; code: string; status: 403 | 503 }>;

type FreeTextDenial = Extract<FreeWebsitePlanningAdmission, {kind:"denied"}>;
type FreeTextAuthorization = Readonly<{kind:"authorized"}> | FreeTextDenial;

const denied = (code: string, status: 403 | 503): FreeTextDenial =>
  ({ kind: "denied", code, status });

/** Caller must supply a fresh server-authenticated access snapshot. No
 * FeatureGrant is created. The canonical ledger rechecks eligibility and
 * available credits atomically on reservation. */
export async function admitV1FreeTextOperation(access: BuildAccessSnapshot, operation: FreeTextOperation): Promise<FreeWebsitePlanningAdmission> {
  const authorization = await authorizeV1FreeTextOperation(access, operation);
  if (authorization.kind === "denied") return authorization;
  try {
    // The same server-owned model and approvals apply to each text operation.
    const candidate={...V1_FREE_FAST_MODEL,tier:"economy",reason:"V1 metered Free text operation"} as const;
    if(access.userId&&localProjectTextScope(access.userId))
      await resolveLocalProjectTextPolicy({userId:access.userId,fundingScope:"free_generation",candidate,at:new Date()});
    else assertZoeProductionBillingReady(candidate);
    return {kind:"metered",fundingScope:"free_generation"};
  } catch {
    return denied("BUILD_AI_BILLING_NOT_READY",503);
  }
}

/** Read-only permission check for reviewed source application and text admission.
 * No provider or funding side effects. A proposal can be applied without buying
 * more credits or requiring a current provider price approval. */
export async function authorizeV1FreeTextOperation(access: BuildAccessSnapshot, operation: FreeTextOperation): Promise<FreeTextAuthorization> {
  const userId = access.userId;
  if (!userId || access.entitlements.length !== 0)
    return denied("V1_FREE_ELIGIBILITY_REQUIRED", 403);
  try {
    const month = await readBuilderFreeMonth({client:prisma,userId});
    if (month.kind !== "active") return denied("V1_FREE_ACTIVATION_REQUIRED", 403);
    const {configuration}=await readBuilderCapabilityRevision(prisma);
    const features = operation === "intent" ? ["chat", "website", "ai_edit", ...(process.env.ZOEBUILD_V1_TEST_MEDIA_CREDITS==="1" ? ["image", "video"] as const : [])] as const :
      operation === "plan" ? ["website"] as const : operation === "answer" ? ["chat"] as const :
      operation === "edit" ? ["ai_edit"] as const : [];
    // Intent is a routing hint, never permission to execute the selected action.
    if (!features.some(feature=>resolveBuilderCapability({configuration,plan:"free",feature,eligible:true,operationReady:true})))
      return denied("BUILDER_V1_FEATURE_NOT_INCLUDED",403);
    return {kind:"authorized"};
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : null;
    if (code === "V1_FREE_ELIGIBILITY_REQUIRED" || code === "V1_FREE_FUNDING_CONFLICT" ||
        code === "V1_FREE_STORAGE_CONFLICT" || code === "V1_FREE_PRESENTATION_CONFLICT")
      return denied("V1_FREE_ELIGIBILITY_REQUIRED", 403);
    return denied("BUILD_AI_BILLING_NOT_READY", 503);
  }
}

/** Existing planning caller uses the same text admission. */
export function admitV1FreeWebsitePlanning(access: BuildAccessSnapshot): Promise<FreeWebsitePlanningAdmission> {
  return admitV1FreeTextOperation(access,"plan");
}
