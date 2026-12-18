import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { appCorsJson, appCorsPreflight, isAppOriginAllowed } from "@/lib/http/appCors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const phases = new Set(["preparing","draining","updating","verifying","completed","restored","cancelled","attention","recovering"]);
/** This endpoint stays independent of the selected ZoeBuild services.
 * It exposes only a fixed-size, root-written public status projection. */
export async function GET(request: Request) {
  if (!isAppOriginAllowed(request)) return appCorsJson(request,{phase:"unknown"},{status:403});
  try {
    const file = await open("/run/zoebuild-maintenance/status.json",constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const st = await file.stat();
      if (!st.isFile() || st.uid!==0 || st.nlink!==1 || (st.mode&0o777)!==0o644 || st.size>4096) throw new Error("invalid status");
      const bytes=Buffer.alloc(4097);
      const {bytesRead}=await file.read(bytes,0,bytes.length,0);
      if(bytesRead!==st.size || bytesRead>4096)throw new Error("invalid status size");
      const v=JSON.parse(bytes.subarray(0,bytesRead).toString("utf8"));
      if(v?.schema!==1 || typeof v.updateId!=="string" || !/^[0-9a-f]{16}$/.test(v.updateId) || !phases.has(v.phase) || typeof v.updatedAt!=="string" || !Number.isFinite(Date.parse(v.updatedAt))) throw new Error("invalid status");
      // Additive schema-1 field; old projections and clients remain compatible.
      const progress=v.progress;
      if(progress!==undefined && (!Number.isInteger(progress) || (v.phase==="completed"?progress!==100:(!["preparing","draining","updating","verifying"].includes(v.phase)||progress<0||progress>=100))))throw new Error("invalid progress");
      return appCorsJson(request,{schema:1,updateId:v.updateId,phase:v.phase,updatedAt:v.updatedAt,...(progress===undefined?{}:{progress})});
    } finally { await file.close(); }
  } catch {return appCorsJson(request,{phase:"unknown"},{status:503});}
}
export const OPTIONS=appCorsPreflight;
