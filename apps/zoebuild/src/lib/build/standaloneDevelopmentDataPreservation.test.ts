import {describe,expect,it,vi} from "vitest";
import {deriveAppDatabaseNames,type AdminSession} from "@zoeskoul/db";
import {observeExistingDevelopmentData,type ExistingDataObservation} from "./standaloneDevelopmentDataPreservation";
const scope={ownerId:"owner",projectId:"project-1",sourceVersion:3,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:"a".repeat(64)};
const initial={name:"20260101_init",checksum:"b".repeat(64)},next={name:"20260102_add",checksum:"c".repeat(64)};
const relation=(name:string,kind="r")=>({name,kind,owned:true,rls:false,inherited:false,persistence:"p"});
const column=(table:string,name:string,type="integer")=>({table,name,type,collation:null});
const applied=(history:typeof initial[])=>history.map(m=>({...m,finished:true,rolledBack:false}));
function fixture(environment:"development"|"verification"="development"){
 const allocationId=(environment==="development"?"d":"e").repeat(32),database=deriveAppDatabaseNames(scope.projectId,environment,allocationId).database;
 const history=environment==="development"?[initial]:[initial,next];
 const state={sid:"123",active:"0",supported:true,relations:[relation('Product"Ledger'),relation("serial_seq","S")],columns:[column('Product"Ledger',"quantity"),column('Product"Ledger',"id","text")],rows:["1".repeat(64),"2".repeat(64)],lastValue:"42",isCalled:true,history:applied(history)};
 let offset=0;
 const query=vi.fn(async(sql:string,_values?:unknown[]):Promise<{rows:Record<string,unknown>[]} >=>{
  if(sql.includes("pg_control_system"))return {rows:[{db:database,sid:state.sid,writable:true,direct:true,admin:true}]};
  if(sql.includes("pg_stat_activity"))return {rows:[{active:state.active}]};
  if(sql.includes("AS supported"))return {rows:[{supported:state.supported}]};
  if(sql.includes("c.relkind AS kind"))return {rows:state.relations};
  if(sql.includes("FROM pg_attribute"))return {rows:state.columns};
  if(sql.includes("migration_name::text"))return {rows:state.history};
  if(sql.startsWith("DECLARE")){offset=0;return {rows:[]};}
  if(sql.startsWith("FETCH")){const rows=state.rows.slice(offset,offset+256).map(digest=>({digest}));offset+=256;return {rows};}
  if(sql.startsWith("SELECT last_value"))return {rows:[{lastValue:state.lastValue,isCalled:state.isCalled}]};
  return {rows:[]};
 });
 const authorize=vi.fn(async()=>true);
 const input:ExistingDataObservation={scope,environment,allocationId,database,history,evidenceKey:"f".repeat(64),admin:{fence:{applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"},connect:async<T>(_db:string,run:(s:AdminSession)=>Promise<T>)=>run({query})},authorize};
 return {input,state,query,authorize};
}
const baseline=()=>observeExistingDevelopmentData(fixture().input);
describe("GEN11B strict existing-data observation",()=>{
 it("reads exact history, old columns and sequence state under a repeatable read-only snapshot and quoted identifiers",async()=>{
  const f=fixture();const result=await observeExistingDevelopmentData(f.input);
  expect(result.tables).toHaveLength(1);expect(result.tables[0]).toMatchObject({count:"2",columns:[{name:"id"},{name:"quantity"}]});expect(result.sequences).toEqual([{name:"serial_seq",lastValue:"42",isCalled:true}]);
  const sql=f.query.mock.calls.map(c=>c[0]);expect(sql).toContain("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");expect(sql.find(s=>s.startsWith("DECLARE"))).toContain('FROM ONLY public."Product""Ledger"');expect(sql).toContain("ROLLBACK");expect(JSON.stringify(result)).not.toContain(f.state.rows[0]);expect(sql.some(s=>/^(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|GRANT|TRUNCATE)\b/.test(s))).toBe(false);
 });
 it("preserves original projections across an additive candidate",async()=>{
  const b=await baseline();const f=fixture("verification");f.state.relations.push(relation("Supplier"));f.state.columns.push(column('Product"Ledger',"supplierId","text"),column("Supplier","id","text"));
  expect(await observeExistingDevelopmentData(f.input,b)).toEqual(b);
  expect(f.query.mock.calls.find(c=>c[0].startsWith("DECLARE"))?.[0]).not.toContain("supplierId");
 });
 it.each(["mutated-row","deleted-row","duplicate-row","missing-table","missing-column","changed-type","sequence-value","sequence-called","history","rls","partition","foreign","other-schema","wrong-cluster","active-session","different-attempt","different-key","rewritten-baseline","tampered-evidence"])("rejects %s rather than reporting preservation",async(kind)=>{
  const b=await baseline();const f=fixture("verification");let input=f.input;
  if(kind==="mutated-row")f.state.rows[1]="3".repeat(64);
  if(kind==="deleted-row")f.state.rows.pop();
  if(kind==="duplicate-row")f.state.rows.push(f.state.rows[1]!);
  if(kind==="missing-table")f.state.relations.shift();
  if(kind==="missing-column")f.state.columns.shift();
  if(kind==="changed-type")f.state.columns[0]!.type="bigint";
  if(kind==="sequence-value")f.state.lastValue="43";
  if(kind==="sequence-called")f.state.isCalled=false;
  if(kind==="history")f.state.history=applied([initial]);
  if(kind==="rls")f.state.relations[0]!.rls=true;
  if(kind==="partition")f.state.relations[0]!.inherited=true;
  if(kind==="foreign")f.state.relations[0]!.kind="f";
  if(kind==="other-schema")f.state.supported=false;
  if(kind==="wrong-cluster")f.state.sid="456";
  if(kind==="active-session")f.state.active="1";
  if(kind==="different-attempt")input={...input,scope:{...scope,attemptId:"12345678-1234-4234-8234-123456789abd"}};
  if(kind==="different-key")input={...input,evidenceKey:"9".repeat(64)};
  if(kind==="rewritten-baseline"){const history=[{...initial,checksum:"9".repeat(64)},next];input={...input,history};f.state.history=applied(history);}
  if(kind==="tampered-evidence")(b.tables[0] as {count:string}).count="999";
  await expect(observeExistingDevelopmentData(input,b)).rejects.toThrow("APP_DATABASE_EXISTING_DATA_PRESERVATION_REQUIRED");
 });
 it("revalidates a durable JSONB-style reordered evidence object",async()=>{
  const b=await baseline();const reorder=(v:unknown):unknown=>Array.isArray(v)?v.map(reorder):v!==null&&typeof v==="object"?Object.fromEntries(Object.entries(v).reverse().map(([k,x])=>[k,reorder(x)])):v;
  const recovered=JSON.parse(JSON.stringify(reorder(b))) as typeof b;
  expect(await observeExistingDevelopmentData(fixture("verification").input,recovered)).toEqual(b);
 });
 it("rejects a candidate as an original baseline",async()=>{await expect(observeExistingDevelopmentData(fixture("verification").input)).rejects.toThrow();});
 it("uses bounded cursor pages without imposing a row limit",async()=>{
  const f=fixture();f.state.rows=Array.from({length:513},()=>"1".repeat(64));expect((await observeExistingDevelopmentData(f.input)).tables[0]?.count).toBe("513");expect(f.query.mock.calls.filter(c=>c[0].startsWith("FETCH"))).toHaveLength(3);
 });
 it("rolls back if authorization is revoked during row observation",async()=>{
  const f=fixture();f.authorize.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(observeExistingDevelopmentData(f.input)).rejects.toThrow();expect(f.query.mock.calls.map(c=>c[0])).toContain("CLOSE zb_data_preservation");expect(f.query.mock.calls.map(c=>c[0])).toContain("ROLLBACK");
 });
});
