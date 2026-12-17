import {prisma} from "@zoeskoul/platform-server/prisma";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {readManagedBinaryCapacity,readNativeStorageInventory,MANAGED_BINARY_RESOURCE} from "@/lib/build/managedBinaryResource";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const json=(payload:unknown,status=200)=>Response.json(payload,{status,headers:{"Cache-Control":"private, no-store"}});
export async function GET(request:Request) {
  let access:Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>;
  try {access=await loadCurrentBuildAccessSnapshot(request,{requireAuthority:true});}
  catch {return json({code:"SESSION_AUTHORITY_UNAVAILABLE"},503);}
  if(!access.userId)return json({code:"UNAUTHORIZED"},401);
  const inventoryRequested=new URL(request.url).searchParams.get("inventory")==="1";
  // Full retained-data scans are migration/reconciliation diagnostics, not
  // a production polling or admission path. Production uses the ledger.
  if(inventoryRequested&&process.env.NODE_ENV==="production")return json({code:"RESOURCE_INVENTORY_UNAVAILABLE"},404);
  try {
    const snapshot=inventoryRequested
      ? await readNativeStorageInventory(prisma,access.userId)
      : await readManagedBinaryCapacity(prisma,access.userId);
    return json({resource:MANAGED_BINARY_RESOURCE,unit:"bytes",...snapshot,
      observedAt:new Date().toISOString(),purchasesAvailable:false,cleanupAvailable:false,staleUploadRecoveryAvailable:true});
  } catch {return json({code:"RESOURCE_CAPACITY_UNAVAILABLE"},503);}
}
