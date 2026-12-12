import type {readNativeRetainedStorageInventory} from "@zoeskoul/platform-server/billing/platformResourceLedger";
import type {StandaloneDatabaseUsage} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
type Inventory=Awaited<ReturnType<typeof readNativeRetainedStorageInventory>>["inventory"];
/** Supplemental observation only. Never mutate the capacity ledger or count
 * a database twice. The platform snapshot has intentionally excluded these bytes. */
export function mergeStandaloneDatabaseInventory(inventory:Inventory,usage:StandaloneDatabaseUsage){
  const valid=(v:unknown):v is string=>typeof v==="string"&&/^(0|[1-9][0-9]*)$/.test(v);
  if(inventory.categories.applicationData!=="0"||inventory.breakdown.applicationData!=="0"||!valid(inventory.retainedDatabaseBytes)||!valid(inventory.observedTotalBytes))throw Error("STANDALONE_DATABASE_INVENTORY_INVALID");
  if(usage.state==="unavailable"){
    if(usage.bytes!==null||usage.databaseCount!==null)throw Error("STANDALONE_DATABASE_INVENTORY_INVALID");
    return {...inventory,applicationDatabaseCoverage:usage.state};
  }
  if(!valid(usage.bytes)||!Number.isSafeInteger(usage.databaseCount)||usage.databaseCount===null||usage.databaseCount<0||(usage.state==="none"&&(usage.bytes!=="0"||usage.databaseCount!==0))||(usage.state==="measured"&&(usage.databaseCount===0||usage.bytes==="0")))throw Error("STANDALONE_DATABASE_INVENTORY_INVALID");
  const bytes=BigInt(usage.bytes);
  return {...inventory,applicationDatabaseCoverage:usage.state,categories:{...inventory.categories,applicationData:usage.bytes},breakdown:{...inventory.breakdown,applicationData:usage.bytes},retainedDatabaseBytes:(BigInt(inventory.retainedDatabaseBytes)+bytes).toString(),observedTotalBytes:(BigInt(inventory.observedTotalBytes)+bytes).toString()};
}
