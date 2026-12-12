import "server-only";
import { readBoundedAdminResponse } from "@zoeskoul/platform-server/server/runnerClient";

export async function readPrivateZoeBuildReadinessObservation():Promise<unknown> {
  const secret=process.env.ZOEBUILD_ADMIN_MONITOR_SECRET;
  if(!secret||!/^[a-f0-9]{64}$/.test(secret))return null;
  const origin=process.env.NODE_ENV==="development"?"http://127.0.0.1:3004":"http://zoebuild:3004";
  const response=await fetch(`${origin}/api/internal/admin/readiness`,{
    method:"GET",headers:{"x-zoebuild-admin-monitor-secret":secret,Accept:"application/json"},
    cache:"no-store",redirect:"error",signal:AbortSignal.timeout(6000),
  });
  const data=await readBoundedAdminResponse(response);
  return data&&typeof data==="object"&&"ok" in data&&data.ok===true?data:null;
}
