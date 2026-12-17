import {expect,it,vi} from "vitest";
import {captureProductionTransactionProof,observeCrossSessionProductionTransaction,validProductionTransactionProof,readProductionRecoveryCheckpoint} from "./projectProductionTransactionProof";
import {productionAllocationRecoveryBinding,recoverPendingProductionRecordMutation,claimProductionRecordInsert,productionRecordInsertReceipt} from "./projectProductionRecordInsertJournal";
const proof={xid:"123456789",pid:12,started:"1780000000.000000",postmaster:"1779999999.000000"};
const checkpoint="1:0/ABC:"+proof.postmaster;
const identity={database:"fixture",runtimeRole:"fixture_r"};
it("captures only a bounded server-generated full xid and backend incarnation",async()=>{
 const query=vi.fn().mockResolvedValue({rows:[proof]});
 expect(await captureProductionTransactionProof({query})).toEqual(proof);
 for(const invalid of [{...proof,xid:"18446744073709551616"},{...proof,pid:0},{...proof,postmaster:"invalid"},{...proof,secret:"value"},null])expect(validProductionTransactionProof(invalid)).toBe(false);
 query.mockResolvedValue({rows:[]});await expect(captureProductionTransactionProof({query})).rejects.toThrow();
});
it("requires matching incarnation, old backend exit and terminal status",async()=>{
 const query=vi.fn().mockResolvedValue({rows:[{status:"committed"}]});
 expect(await observeCrossSessionProductionTransaction({query},identity,proof)).toBe("committed");
 expect(query.mock.calls[0]![0]).toContain("pg_postmaster_start_time");expect(query.mock.calls[0]![0]).toContain("NOT EXISTS");expect(query.mock.calls[0]![1]).toEqual([identity.database,identity.runtimeRole,proof.postmaster,proof.pid,proof.started,proof.xid]);
 for(const status of [null,"in progress","unknown"]){query.mockResolvedValue({rows:[{status}]});expect(await observeCrossSessionProductionTransaction({query},identity,proof)).toBeNull();}
 query.mockResolvedValue({rows:[{status:"aborted"}]});expect(await observeCrossSessionProductionTransaction({query},identity,proof)).toBe("rolled_back");
 query.mockRejectedValue(Error("lost"));expect(await observeCrossSessionProductionTransaction({query},identity,proof)).toBeNull();
});
it("atomically binds proof on claim and conditionally settles only exact pending evidence",async()=>{
 const key=Buffer.alloc(32,4),binding=productionAllocationRecoveryBinding(key.toString("hex"),{ownerId:"owner",projectId:"project",resourceId:"resource",allocationId:"a".repeat(32),database:"fixture",clusterSystemId:"123"}),r=productionRecordInsertReceipt({projectId:"project",ownerId:"owner",key,request:{action:"insert",table:"products",token:"token",values:[]}});
 const query=vi.fn().mockResolvedValueOnce([{id:r.id}]);const client={$queryRaw:query} as unknown as Parameters<typeof claimProductionRecordInsert>[0];
 expect(await claimProductionRecordInsert(client,r,{binding,proof,checkpoint})).toBe(true);
 expect(query.mock.calls[0]![0].join("?")).toContain('"transactionProof"');expect(query.mock.calls[0]!.at(-1)).toBe(JSON.stringify({proof,checkpoint}));
 const observe=vi.fn().mockResolvedValue("committed"),authorize=vi.fn().mockResolvedValue(true),input={projectId:r.projectId,ownerId:r.ownerId,binding,observe,authorize};
 const row={id:r.id,transactionProof:JSON.stringify({proof,checkpoint})};
 query.mockResolvedValueOnce([row]).mockResolvedValueOnce([{id:r.id}]);expect(await recoverPendingProductionRecordMutation(client,input)).toBe(true);expect(observe).toHaveBeenCalledWith(proof,checkpoint);
 expect(query.mock.calls[2]![0].join("?")).toContain(`"state"='dispatching'`);
 query.mockResolvedValueOnce([row]).mockResolvedValueOnce([]);expect(await recoverPendingProductionRecordMutation(client,input)).toBe(false);
 query.mockResolvedValueOnce([row]);authorize.mockResolvedValueOnce(true).mockResolvedValueOnce(false);expect(await recoverPendingProductionRecordMutation(client,input)).toBe(false);
 query.mockResolvedValueOnce([{...row,transactionProof:"invalid"}]);expect(await recoverPendingProductionRecordMutation(client,input)).toBe(false);
 query.mockResolvedValueOnce([row]);observe.mockResolvedValueOnce(null);expect(await recoverPendingProductionRecordMutation(client,input)).toBe(false);
});

it("uses an independently verified checkpoint and refuses malformed or unavailable cluster evidence",async()=>{
 const query=vi.fn().mockResolvedValue({rows:[{timeline:"1",checkpoint:"0/ABC",postmaster:proof.postmaster}]});
 expect(await readProductionRecoveryCheckpoint({query},"123")).toBe(checkpoint);expect(query.mock.calls[0]![1]).toEqual(["123"]);expect(query.mock.calls[0]![0]).toContain("pg_control_system");
 query.mockResolvedValue({rows:[{timeline:"1",checkpoint:"bad",postmaster:proof.postmaster}]});expect(await readProductionRecoveryCheckpoint({query},"123")).toBeNull();
 query.mockRejectedValue(Error("unavailable"));expect(await readProductionRecoveryCheckpoint({query},"123")).toBeNull();
});
