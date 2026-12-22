import "server-only";
import {readOwnedStandaloneDatabaseUsage} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {mergeStandaloneDatabaseInventory} from "../billing/standaloneDatabaseInventory";
import type { Prisma, PrismaClient } from "@zoeskoul/db";
import { reservePlatformResourceInTransaction, finishPlatformResourceInTransaction, readPlatformResourceCapacity, readNativeRetainedStorageInventory, MANAGED_BINARY_RESOURCE, managedBinaryIncludedBytes, retainedManagedBinaryBytes, ensureManagedBinaryResourceAccount } from "@zoeskoul/platform-server/billing/platformResourceLedger";

export { MANAGED_BINARY_RESOURCE, managedBinaryIncludedBytes } from "@zoeskoul/platform-server/billing/platformResourceLedger";
export function readManagedBinaryCapacity(client:PrismaClient,ownerId:string) {
  return readPlatformResourceCapacity(client,{userId:ownerId,resource:MANAGED_BINARY_RESOURCE},async tx=>({
    included:managedBinaryIncludedBytes(),used:await retainedManagedBinaryBytes(tx,ownerId),
  }));
}
export async function readNativeStorageInventory(client:PrismaClient,ownerId:string) {
  const snapshot=await readNativeRetainedStorageInventory(client,ownerId);
  const usage=await readOwnedStandaloneDatabaseUsage(client,ownerId);
  return {...snapshot,inventory:mergeStandaloneDatabaseInventory(snapshot.inventory,usage)};
}
export class ManagedBinaryCapacityRequired extends Error {
  constructor(readonly shortfall: string, readonly capacity: Record<string,string>) {
    super("Native file storage capacity reached. Increase capacity or manage retained files before retrying.");
    this.name = "ManagedBinaryCapacityRequired";
  }
}
/** Initialize only absent accounts. Concurrent creators converge through the
 * unique account key. Existing retained intents are conservatively counted,
 * including unresolved pending objects. Do not infer absence from a failed PUT.
 * All subsequent writers must use this resource lock; never reset usage on save. */
export async function reserveManagedBinaryUpload(tx: Prisma.TransactionClient, input: {ownerId:string;assetId:string;byteLength:number;admitBeyondCapacity?:boolean}) {
  const scope = {userId:input.ownerId, resource:MANAGED_BINARY_RESOURCE};
  if (!Number.isSafeInteger(input.byteLength) || input.byteLength <= 0) throw Error("MANAGED_BINARY_BYTES_INVALID");
  await ensureManagedBinaryResourceAccount(tx,input.ownerId);
  const result = await reservePlatformResourceInTransaction(tx,{...scope,operationKey:input.assetId,maximumUnits:BigInt(input.byteLength),...(input.admitBeyondCapacity===true?{admitBeyondCapacity:true as const}:{})});
  if (result.kind === "capacity_required") throw new ManagedBinaryCapacityRequired(result.shortfall,result.capacity);
  if (result.kind !== "reserved") throw Error("MANAGED_BINARY_RESERVATION_CONFLICT");
}
export async function settleManagedBinaryUpload(tx:Prisma.TransactionClient,input:{ownerId:string;assetId:string;byteLength:number}) {
  const result=await finishPlatformResourceInTransaction(tx,{userId:input.ownerId,resource:MANAGED_BINARY_RESOURCE,
    operationKey:input.assetId,outcome:"settled",actualUnits:BigInt(input.byteLength)});
  if (!result.changed) throw Error("MANAGED_BINARY_SETTLEMENT_CONFLICT");
}
