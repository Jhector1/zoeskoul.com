import {expect,it,vi} from "vitest";
import {claimProductionRecordInsert,productionRecordInsertReceipt,settleProductionRecordInsert,settleRolledBackProductionRecordMutation,productionRecordMutationReceipt,publicationMutationGateAvailable,claimCoordinatedProductionRecordMutation} from "./projectProductionRecordInsertJournal";
const request={action:"insert" as const,table:"products",token:"fixture-token",values:[{column:"name",value:"private-value"}]};
const input={projectId:"project",ownerId:"owner",key:Buffer.alloc(32,7),request};
it("stores only keyed metadata, with a stable single-dispatch token identity",()=>{
 const receipt=productionRecordInsertReceipt(input),changed=productionRecordInsertReceipt({...input,request:{...request,values:[{column:"name",value:"other"}]}});
 expect(receipt.id).toBe(changed.id);expect(receipt.requestMac).not.toBe(changed.requestMac);expect(receipt.binding).toBe(changed.binding);expect(JSON.stringify(receipt)).not.toContain("private-value");expect(JSON.stringify(receipt)).not.toContain("fixture-token");expect(productionRecordInsertReceipt({...input,key:Buffer.alloc(32,8)}).binding).not.toBe(receipt.binding);
});
it("claims once, never reopens a retained reservation, and only settles the exact receipt",async()=>{
 const r=productionRecordInsertReceipt(input),query=vi.fn().mockResolvedValueOnce([{id:r.id}]).mockResolvedValueOnce([]).mockResolvedValueOnce([{id:r.id}]).mockResolvedValueOnce([]),client={$queryRaw:query} as unknown as Parameters<typeof claimProductionRecordInsert>[0];
 expect(await claimProductionRecordInsert(client,r)).toBe(true);expect(await claimProductionRecordInsert(client,r)).toBe(false);await settleProductionRecordInsert(client,r);await expect(settleProductionRecordInsert(client,r)).rejects.toThrow();
 expect(query.mock.calls[0]![0].join("?")).toContain('ON CONFLICT ("id") DO NOTHING');expect(query.mock.calls[2]![0].join("?")).toContain(`"state"='dispatching'`);
});

it("uses keyed row-operation receipts and preserves the insert identity",()=>{
 const update={...input,request:{action:"update" as const,table:"products",column:"name",token:request.token,value:"private-value"}};
 const u=productionRecordMutationReceipt(update),d=productionRecordMutationReceipt({...input,request:{action:"delete",table:request.table,token:request.token}});
 expect(u.id).not.toBe(d.id);expect(u.id).not.toBe(productionRecordInsertReceipt(input).id);expect(JSON.stringify(u)).not.toContain("private-value");expect(productionRecordMutationReceipt(update)).toEqual(u);expect(productionRecordMutationReceipt(input)).toEqual(productionRecordInsertReceipt(input));
});
it("serializes admission against exact publication and outstanding receipts",async()=>{
 const r=productionRecordMutationReceipt(input),selection={operationId:"op",deploymentId:"deployment",generation:"1",activationToken:"token"};
 const query=vi.fn().mockResolvedValueOnce([{id:r.projectId}]).mockResolvedValueOnce([{busy:true}]).mockResolvedValueOnce([{id:r.projectId}]).mockResolvedValueOnce([{busy:false}]).mockResolvedValueOnce([{allowed:false}]).mockResolvedValueOnce([{id:r.projectId}]).mockResolvedValueOnce([{busy:false}]).mockResolvedValueOnce([{allowed:true}]).mockResolvedValueOnce([{id:r.id}]);
 const transaction=vi.fn(async(fn:(tx:unknown)=>Promise<unknown>)=>fn({$queryRaw:query}));const client={$transaction:transaction} as unknown as Parameters<typeof claimCoordinatedProductionRecordMutation>[0];
 expect(await claimCoordinatedProductionRecordMutation(client,r,selection)).toBe(false);expect(await claimCoordinatedProductionRecordMutation(client,r,selection)).toBe(false);expect(await claimCoordinatedProductionRecordMutation(client,r,selection)).toBe(true);
 expect(transaction.mock.calls).toHaveLength(3);expect(transaction.mock.calls.every(call=>(call as unknown[])[1]&&JSON.stringify((call as unknown[])[1])===JSON.stringify({isolationLevel:"Serializable"}))).toBe(true);
 const queryText=query.mock.calls[7]![0].join("?");expect(queryText).toContain('"BuildHostedActivation"');expect(queryText).toContain("q.status IN ('queued','running')");expect(queryText).toContain('pending."completedAt" IS NULL');
 const tx={$queryRaw:vi.fn().mockResolvedValueOnce([{id:r.projectId}]).mockResolvedValueOnce([{busy:true}])} as unknown as Parameters<typeof publicationMutationGateAvailable>[0];expect(await publicationMutationGateAvailable(tx,r.projectId)).toBe(false);
});

it("records only an exact acknowledged rollback and never reopens the consumed receipt",async()=>{
 const r=productionRecordInsertReceipt(input),query=vi.fn().mockResolvedValueOnce([{id:r.id}]).mockResolvedValueOnce([]).mockResolvedValueOnce([]),client={$queryRaw:query} as unknown as Parameters<typeof claimProductionRecordInsert>[0];
 await settleRolledBackProductionRecordMutation(client,r);
 const [sql,...args]=query.mock.calls[0]!;expect(sql.join("?")).toContain(`"state"='rolled_back'`);expect(sql.join("?")).toContain(`"state"='dispatching'`);expect(args).toEqual([r.id,r.projectId,r.ownerId,r.binding,r.requestMac]);
 await expect(settleRolledBackProductionRecordMutation(client,r)).rejects.toThrow();expect(await claimProductionRecordInsert(client,r)).toBe(false);
});
