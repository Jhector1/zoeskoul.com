import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin/requireAdmin";
import { isHealthScope, projectLocalHealthSnapshot } from "@/lib/admin/health/localHealthSnapshot";

import { readPrivateZoeBuildReadinessObservation } from "@/lib/admin/health/privateZoeBuildReadinessObservation";
import { projectProductionZoeBuildHealth } from "@/lib/admin/health/productionZoeBuildHealth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const maxBytes = 16_384;

async function readLocalSnapshot(): Promise<unknown> {
  // No caller-selected paths or environment selectors; production never reads this file.
  const file = await open(join(homedir(), ".zoeskoul/health/local-development.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await file.stat();
    if (!st.isFile() || st.size > maxBytes || st.size < 1 || (st.mode & 0o077) !== 0 || typeof process.getuid !== "function" || st.uid !== process.getuid()) return null;
    const data = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await file.read(data, 0, data.length, 0);
    if (bytesRead !== st.size) return null;
    return JSON.parse(data.subarray(0, bytesRead).toString("utf8"));
  } finally { await file.close(); }
}

export async function GET(request: Request) {
  const denied = await requireAdmin(request);
  if (denied) {
    denied.headers.set("Cache-Control", headers["Cache-Control"]);
    return denied;
  }
  const scope = new URL(request.url).searchParams.get("scope");
  if (!isHealthScope(scope)) return NextResponse.json({ error: "Unknown health scope" }, { status: 400, headers });
  if (process.env.NODE_ENV === "production" && scope === "zoebuild") {
    let observation: unknown = null;
    try { observation = await readPrivateZoeBuildReadinessObservation(); } catch { /* unavailable, never healthy */ }
    return NextResponse.json(projectProductionZoeBuildHealth(observation), { headers });
  }
  if (process.env.NODE_ENV !== "development") {
    return NextResponse.json({ ...projectLocalHealthSnapshot(scope, null), environment: "unconfigured", collection: "unavailable" }, { headers });
  }
  let snapshot: unknown = null;
  try { snapshot = await readLocalSnapshot(); } catch { /* Missing or invalid data is not a healthy result. */ }
  return NextResponse.json(projectLocalHealthSnapshot(scope, snapshot), { headers });
}
