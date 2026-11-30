import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin/requireAdmin";
import { projectReleaseFlags } from "@zoeskoul/build-executor-contracts";
import { readPrivateReleaseFlagObservation } from "@/lib/admin/health/privateReleaseFlagObservation";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = {"Cache-Control":"private, no-store", "X-Content-Type-Options":"nosniff"};

export async function GET(request: Request) {
  const denied = await requireAdmin(request);
  if (denied) { denied.headers.set("Cache-Control", headers["Cache-Control"]); return denied; }
  let data: unknown = null;
  try { data = await readPrivateReleaseFlagObservation(); } catch { /* unavailable is not disabled or healthy */ }
  return NextResponse.json({ok:true, observedAt:Date.now(), flags:projectReleaseFlags(data)}, {headers});
}
