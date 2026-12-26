import {it,expect,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
import {createHash} from "node:crypto";
import {reconcilePendingUpload,recoverRecordedIntent} from "./managedBinaryUploadJournal";

const ownerId="owner_test",buildProjectId="project_test",assetId="asset_"+"4".repeat(32);
const bytes=Buffer.from("uploaded bytes"),sha256=createHash("sha256").update(bytes).digest("hex");
const objectKey=["project-media",ownerId,buildProjectId,assetId,sha256].join("/");
const intent={ownerId,buildProjectId,assetId,objectKey,sha256,mimeType:"image/jpeg",byteLength:bytes.length,updatedAt:new Date(1)};
const row={objectKey,buildId:buildProjectId,bytes:BigInt(bytes.length),sha256,mime:intent.mimeType,kind:"intent",intentId:assetId,state:"committed"};
function database(reserved=false){
 const account={usedUnits:row.bytes};
 const findFirst=vi.fn(async()=>intent as typeof intent|null),claim=vi.fn(async()=>({count:1}));
 const create=vi.fn(),update=vi.fn(),settle=vi.fn();
 const hold={state:"reserved",maximumUnits:row.bytes,settledUnits:0n};
 const tx={buildManagedBinaryUploadIntent:{findFirst,updateMany:claim},
   platformResourceAccount:{findUnique:async()=>account,findUniqueOrThrow:async()=>account,update},
   platformResourceReservation:{findUnique:vi.fn(async()=>reserved?hold:null),findUniqueOrThrow:async()=>hold,create,update:settle},
   $queryRaw:async()=>[{userId:ownerId}]};
 const transaction=vi.fn((work:(t:typeof tx)=>Promise<unknown>)=>work(tx));
 return {client:{...tx,$transaction:transaction} as unknown as PrismaClient,findFirst,claim,transaction,create,update,settle};
}
it("dry-runs the same owner-bound read and retains ambiguous pending uploads",async()=>{
 const db=database(true);
 await reconcilePendingUpload(db.client,ownerId,async()=>bytes,true);
 expect(db.claim).not.toHaveBeenCalled();expect(db.transaction).not.toHaveBeenCalled();
 expect(await reconcilePendingUpload(db.client,ownerId,async()=>null)).toBe("missing");
 expect(await reconcilePendingUpload(db.client,ownerId,async()=>Buffer.alloc(bytes.length))).toBe("inconsistent");
 expect(db.transaction).not.toHaveBeenCalled();
 await reconcilePendingUpload(db.client,ownerId,async()=>bytes);
 expect(db.settle).toHaveBeenCalledOnce();expect(db.update).toHaveBeenCalledOnce();
 expect(db.claim).toHaveBeenLastCalledWith(expect.objectContaining({where:expect.objectContaining({ownerId,buildProjectId,sha256,objectKey,state:"pending"})}));
});
it("preserves bootstrap usage and rechecks ownership before attaching an absent historical receipt",async()=>{
 const db=database();
 expect(await recoverRecordedIntent(db.client,ownerId,row,true)).toBe("recoverable");
 expect(db.transaction).not.toHaveBeenCalled();
 await expect(recoverRecordedIntent(db.client,"foreign",row)).rejects.toThrow("OBJECT_KEY_MISMATCH");
 db.findFirst.mockResolvedValueOnce(null);
 await expect(recoverRecordedIntent(db.client,ownerId,row)).rejects.toThrow("JOURNAL_CONFLICT");
 expect(db.create).not.toHaveBeenCalled();
 expect(await recoverRecordedIntent(db.client,ownerId,row)).toBe("recovered");
 expect(db.update).not.toHaveBeenCalled();
 expect(db.create).toHaveBeenCalledExactlyOnceWith({data:expect.objectContaining({state:"settled",userId:ownerId,operationKey:assetId,settledUnits:row.bytes})});
});
