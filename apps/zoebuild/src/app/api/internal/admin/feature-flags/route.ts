import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { observeReleaseFlags, validateFlagSnapshot } from "@zoeskoul/build-executor-contracts";
import { readRunnerFeatureFlagSnapshot } from "@zoeskoul/platform-server/server/runnerClient";
import { readReleaseFlagBuildReceipt } from "@/lib/build/releaseFlagBuildReceipt";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = {"Cache-Control":"private, no-store", "X-Content-Type-Options":"nosniff"};
function authorized(value: string | null): boolean {
  const secret = process.env.ZOEBUILD_ADMIN_MONITOR_SECRET;
  return !!secret && /^[a-f0-9]{64}$/.test(secret) && !!value && /^[a-f0-9]{64}$/.test(value) &&
    timingSafeEqual(Buffer.from(value), Buffer.from(secret));
}
export async function GET(request: Request) {
  if (!authorized(request.headers.get("x-zoebuild-admin-monitor-secret"))) return NextResponse.json({ok:false}, {status:403, headers});
  // Direct static references intentionally preserve Next's build-time public values.
  const browserValues = {
    NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_PREVIEW_STABLE_URL_ENABLED: process.env.NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_PREVIEW_STABLE_URL_ENABLED,
    NEXT_PUBLIC_ZOEBUILD_NATIVE_IFRAME_HMR_ENABLED: process.env.NEXT_PUBLIC_ZOEBUILD_NATIVE_IFRAME_HMR_ENABLED,
    NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_HMR_LOCAL_HTTP_ENABLED: process.env.NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_HMR_LOCAL_HTTP_ENABLED,
    NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_APPLICATION_RPC_ENABLED: process.env.NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_APPLICATION_RPC_ENABLED,
    NEXT_PUBLIC_ZOEBUILD_PROJECT_THUMBNAILS_ENABLED: process.env.NEXT_PUBLIC_ZOEBUILD_PROJECT_THUMBNAILS_ENABLED,
    NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_PREVIEW_EDITOR_ENABLED: process.env.NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_PREVIEW_EDITOR_ENABLED,
  };
  const mode = process.env.NODE_ENV;
  const app = observeReleaseFlags("zoebuild", process.env, mode);
  const receipt = mode === "production" ? await readReleaseFlagBuildReceipt() : null;
  const browser = mode === "production" ? receipt?.browser ?? null : observeReleaseFlags("browser-build", browserValues, mode);
  let runner: unknown = null;
  try { runner = validateFlagSnapshot("runner", await readRunnerFeatureFlagSnapshot()); } catch { /* no raw service error */ }
  return NextResponse.json({ok:true, zoebuild:app, "browser-build":browser, "image-build":receipt?.image ?? null, runner}, {headers});
}
