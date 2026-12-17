import {describe,it,expect,vi} from "vitest";
import {parseDatabaseRecordMutation} from "./projectDatabaseBrowserContract";
import {databaseInsertPage,deleteDatabaseRow,insertDatabaseRow} from "./projectDatabaseRecordCrud";
import {databaseEditMetadata,sealDatabaseRow} from "./projectDatabaseRecordEdit";
import {mutateProjectDatabaseRecord} from "./projectDatabaseBrowserQuery";
const table='order"test',name='public."order""test"',identity={database:"d",runtimeRole:"r",migrationRole:"m"};
const context=(byte=7)=>({key:Buffer.alloc(32,byte),authorize:vi.fn(async()=>true)});
const column=(name:string,type_id:number,required:boolean,default_expr:string|null=null)=>({name,type_id,required,default_expr,position:1,modifier:-1,generated:"",identity:"",collation:"0",writable:true});
function session(options:{referenced?:boolean;stale?:boolean;changed?:boolean;fail?:boolean;unsafe?:boolean;commitFail?:boolean;rollbackFail?:boolean;status?:string|null;statusFailure?:boolean;badProof?:boolean}={}){
 const query=vi.fn(async(sql:string,_values?:unknown[])=>{
  if(sql==="COMMIT"&&options.commitFail)throw Error("commit response lost");
  if(sql==="ROLLBACK"&&options.rollbackFail)throw Error("rollback response lost");
  if(sql.includes("pg_current_xact_id()"))return {rows:options.badProof?[]:[{xid:"123456789",pid:123,started:"1780000000.123456"}]};
  if(sql.includes("pg_xact_status")){if(options.statusFailure)throw Error("status unavailable");return {rows:[{status:options.status??null}]};}
  if(sql.startsWith("SELECT current_database"))return {rows:[{ok:true}]};
  if(sql.includes("pg_try_advisory_xact_lock"))return {rows:[{locked:true}]};
  if(sql.includes("AS allowed FROM pg_class"))return {rows:[{allowed:!options.unsafe}]};
  if(sql.includes("FROM pg_class c"))return {rows:[{oid:"42",readable:true}]};
  if(sql.includes("LEFT JOIN pg_attrdef"))return {rows:[column("id",23,true),column('title"',25,false,options.changed?"'new'":"'default'")]};
  if(sql.includes("FROM pg_index"))return {rows:[{name:"id",type_id:23,position:1,modifier:-1,collation:"0"}]};
  if(sql.includes("has_column_privilege(a.attrelid"))return {rows:[{name:'title"',type_id:25,position:2,modifier:-1,collation:"100"}]};
  if(sql.includes("has_table_privilege($1::oid,'DELETE')"))return {rows:[{allowed:!options.referenced}]};
  if(sql.startsWith("INSERT INTO")||sql.startsWith("DELETE FROM")){if(options.fail)throw Error("constraint");return {rows:options.stale?[]:[{changed:1}]};}
  return {rows:[]};
 });return {query};
}
async function insertFixture(c=context()){
 const page=await databaseInsertPage(session(),"42",table,c);if(!page)throw Error("NO_INSERT_PAGE");return {c,request:{action:"insert" as const,table,token:page.token,values:[{column:"id",value:"9"},{column:'title"',value:"x'); DELETE FROM other;--"}]}};
}
async function deleteFixture(c=context()){
 const meta=await databaseEditMetadata(session(),"42");if(!meta)throw Error("NO_DELETE_META");const token=sealDatabaseRow(c,{oid:"42",table,keyColumn:"id",keyValue:"9",version:"123",tuple:"(0,1)",schema:meta.schema});if(!token)throw Error("NO_TOKEN");return {c,request:{action:"delete" as const,table,token}};
}
describe("bounded development insert and delete",()=>{
 it("validates exact requests and rejects SQL, duplicate fields and excess payload",async()=>{const {request}=await insertFixture();expect(parseDatabaseRecordMutation(request)).toEqual(request);for(const bad of [{...request,environment:"production"},{...request,sql:"DROP TABLE x"},{...request,values:[request.values[0],request.values[0]]},{...request,values:[{column:"id",value:"é".repeat(257)}]},{...request,values:Array.from({length:4},(_,i)=>({column:"c"+i,value:"x".repeat(512)}))}])expect(parseDatabaseRecordMutation(bad)).toBeNull();});
 it("quotes columns, binds values and reauthorizes before commit",async()=>{const {c,request}=await insertFixture(),s=session();expect(await mutateProjectDatabaseRecord(s,identity,request,c)).toEqual({kind:"insert",changed:true});const call=s.query.mock.calls.find(([sql])=>sql.startsWith("INSERT INTO"))!;expect(call[0]).toContain('("id","title""") VALUES ($1::pg_catalog.int4,$2::pg_catalog.text)');expect(call[0]).not.toContain(request.values[1]!.value);expect(call[1]).toEqual(request.values.map(v=>v.value));expect(c.authorize).toHaveBeenCalledTimes(2);expect(s.query.mock.calls.at(-1)?.[0]).toBe("COMMIT");});
 it("refuses stale schema, foreign token, missing required and unsupported columns",async()=>{const {c,request}=await insertFixture();for(const [s,r,key] of [[session({changed:true}),request,c],[session(),request,context(8)],[session(),{...request,values:[]},c],[session(),{...request,values:[...request.values,{column:"unknown",value:"x"}]},c],[session({unsafe:true}),request,c]] satisfies [ReturnType<typeof session>,typeof request,typeof c][]){expect(await insertDatabaseRow(s,"42",name,r,key)).toBe(false);expect(s.query.mock.calls.some(([sql])=>sql.startsWith("INSERT INTO"))).toBe(false);}});
 it("deletes exactly one signed row and refuses stale references",async()=>{const {c,request}=await deleteFixture(),s=session();expect(await mutateProjectDatabaseRecord(s,identity,request,c)).toEqual({kind:"delete",changed:true});const call=s.query.mock.calls.find(([sql])=>sql.startsWith("DELETE FROM"))!;expect(call[0]).toContain('DELETE FROM ONLY '+name);expect(call[1]).toEqual(["9","123","(0,1)"]);expect(await mutateProjectDatabaseRecord(session({stale:true}),identity,request,c)).toEqual({kind:"delete",changed:false});});
 it("does not delete referenced tables or accept an insert token as a row token",async()=>{const {c,request}=await deleteFixture(),s=session({referenced:true});expect(await deleteDatabaseRow(s,"42",name,request,c)).toBe(false);expect(s.query.mock.calls.some(([sql])=>sql.startsWith("DELETE FROM"))).toBe(false);const insert=await insertFixture(c);expect(await deleteDatabaseRow(session(),"42",name,{...request,token:insert.request.token},c)).toBe(false);});
 it("rolls back constraints and changed authorization",async()=>{const {c,request}=await insertFixture(),s=session({fail:true});await expect(mutateProjectDatabaseRecord(s,identity,request,c)).rejects.toThrow();expect(s.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");const d=session();c.authorize.mockResolvedValueOnce(true).mockResolvedValueOnce(false);await expect(mutateProjectDatabaseRecord(d,identity,request,c)).rejects.toThrow();expect(d.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");});
});

it("issues distinct expiring production insert tokens and claims before SQL",async()=>{
 const spent=new Set<string>();const c={...context(),production:true as const,claimInsert:vi.fn(async(r:{token:string})=>{if(spent.has(r.token))return false;spent.add(r.token);return true;})};
 const {request}=await insertFixture(c),next=await insertFixture(c);expect(request.token).not.toBe(next.request.token);
 const s=session();expect(await mutateProjectDatabaseRecord(s,identity,request,c)).toEqual({kind:"insert",changed:true});expect(c.claimInsert.mock.invocationCallOrder[0]).toBeLessThan(s.query.mock.invocationCallOrder[s.query.mock.calls.findIndex(([sql])=>sql.startsWith("INSERT INTO"))]!);
 const replay=session();expect(await mutateProjectDatabaseRecord(replay,identity,request,c)).toEqual({kind:"insert",changed:false});expect(replay.query.mock.calls.some(([sql])=>sql.startsWith("INSERT INTO"))).toBe(false);
 const dev=await insertFixture();expect(await insertDatabaseRow(session(),"42",name,dev.request,c)).toBe(false);expect(await insertDatabaseRow(session(),"42",name,next.request,context())).toBe(false);
 const wrong=session({changed:true});expect(await insertDatabaseRow(wrong,"42",name,next.request,c)).toBe(false);
 const failed=session({fail:true});await expect(mutateProjectDatabaseRecord(failed,identity,next.request,c)).rejects.toThrow();expect(await mutateProjectDatabaseRecord(session(),identity,next.request,c)).toEqual({kind:"insert",changed:false});
 const third=await insertFixture(c);const time=vi.spyOn(Date,"now").mockReturnValue(Date.now()+16*60*1000);try{expect(await insertDatabaseRow(session(),"42",name,third.request,c)).toBe(false);}finally{time.mockRestore();}
});

it("only reports outcomes acknowledged by the original production transaction",async()=>{
 const onOutcome=vi.fn(async(_outcome:"committed"|"rolled_back")=>{});
 const c={...context(),production:true as const,claimInsert:vi.fn(async()=>true),onOutcome};
 const {request}=await insertFixture(c);
 const success=session();expect(await mutateProjectDatabaseRecord(success,identity,request,c)).toEqual({kind:"insert",changed:true});expect(onOutcome).toHaveBeenLastCalledWith("committed");
 expect(success.query.mock.invocationCallOrder.at(-1)!).toBeLessThan(onOutcome.mock.invocationCallOrder[0]!);
 onOutcome.mockClear();const constraint=session({fail:true});await expect(mutateProjectDatabaseRecord(constraint,identity,request,c)).rejects.toThrow("constraint");expect(onOutcome).toHaveBeenCalledExactlyOnceWith("rolled_back");expect(constraint.query.mock.invocationCallOrder.at(-1)!).toBeLessThan(onOutcome.mock.invocationCallOrder[0]!);
 onOutcome.mockClear();const unknownCommit=session({commitFail:true});await expect(mutateProjectDatabaseRecord(unknownCommit,identity,request,c)).rejects.toThrow("commit response lost");expect(unknownCommit.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");expect(onOutcome).not.toHaveBeenCalled();
 const unknownRollback=session({fail:true,rollbackFail:true});await expect(mutateProjectDatabaseRecord(unknownRollback,identity,request,c)).rejects.toThrow("rollback response lost");expect(onOutcome).not.toHaveBeenCalled();
 const denied=session();c.authorize.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);await expect(mutateProjectDatabaseRecord(denied,identity,request,c)).rejects.toThrow();expect(onOutcome).toHaveBeenCalledExactlyOnceWith("rolled_back");expect(denied.query.mock.calls.some(([sql])=>sql.startsWith("INSERT INTO"))).toBe(false);
 onOutcome.mockClear();const settlementFailure=session();onOutcome.mockRejectedValueOnce(Error("platform unavailable"));await expect(mutateProjectDatabaseRecord(settlementFailure,identity,request,c)).rejects.toThrow("platform unavailable");expect(settlementFailure.query.mock.calls.at(-1)?.[0]).toBe("COMMIT");expect(onOutcome).toHaveBeenCalledExactlyOnceWith("committed");
});

it("recovers only terminal status of the original production transaction, never redispatches",async()=>{
 const onOutcome=vi.fn(async(_outcome:"committed"|"rolled_back")=>{}),claimInsert=vi.fn(async()=>true);
 const c={...context(),production:true as const,claimInsert,onOutcome,recoverSameSessionOutcome:true as const};
 const {request}=await insertFixture(c);
 const lost=session({commitFail:true,status:"committed"});expect(await mutateProjectDatabaseRecord(lost,identity,request,c)).toEqual({kind:"insert",changed:true});
 expect(onOutcome).toHaveBeenCalledExactlyOnceWith("committed");expect(lost.query.mock.calls.filter(([sql])=>sql.startsWith("INSERT INTO"))).toHaveLength(1);
 const evidence=lost.query.mock.calls.at(-1)!;expect(evidence[0]).toContain("pg_backend_pid()=$2::pg_catalog.int4");expect(evidence[0]).toContain("backend_start");expect(evidence[1]).toEqual(["123456789",123,"1780000000.123456"]);
 onOutcome.mockClear();const aborted=session({commitFail:true,status:"aborted"});await expect(mutateProjectDatabaseRecord(aborted,identity,request,c)).rejects.toThrow("commit response lost");expect(onOutcome).toHaveBeenCalledExactlyOnceWith("rolled_back");
 onOutcome.mockClear();const lostRollback=session({fail:true,rollbackFail:true,status:"aborted"});await expect(mutateProjectDatabaseRecord(lostRollback,identity,request,c)).rejects.toThrow("rollback response lost");expect(onOutcome).toHaveBeenCalledExactlyOnceWith("rolled_back");
 for(const opts of [{status:null},{status:"in progress"},{statusFailure:true}]){onOutcome.mockClear();await expect(mutateProjectDatabaseRecord(session({...opts,commitFail:true}),identity,request,c)).rejects.toThrow("commit response lost");expect(onOutcome).not.toHaveBeenCalled();}
 onOutcome.mockClear();const invalid=session({badProof:true});const claims=claimInsert.mock.calls.length;await expect(mutateProjectDatabaseRecord(invalid,identity,request,c)).rejects.toThrow("DATABASE_BROWSER_UNAVAILABLE");expect(claimInsert.mock.calls).toHaveLength(claims);expect(invalid.query.mock.calls.some(([sql])=>sql.startsWith("INSERT INTO"))).toBe(false);
 onOutcome.mockClear();onOutcome.mockRejectedValueOnce(Error("receipt unavailable"));await expect(mutateProjectDatabaseRecord(session({commitFail:true,status:"committed"}),identity,request,c)).rejects.toThrow("receipt unavailable");expect(onOutcome).toHaveBeenCalledExactlyOnceWith("committed");
});
