import {describe,expect,it,vi} from "vitest";
import {parseDatabaseRecordUpdate} from "./projectDatabaseBrowserContract";
import {browseProjectDatabase,updateProjectDatabaseRecord} from "./projectDatabaseBrowserQuery";
import {openDatabaseRow} from "./projectDatabaseRecordEdit";
const identity={database:"app",runtimeRole:"app_runtime",migrationRole:"app_migration"};
const table='products"special';
const column='name"quoted';
const context=(key=1)=>({key:Buffer.alloc(32,key),authorize:vi.fn(async()=>true)});
function fixture(options:{stale?:boolean;noKey?:boolean;badIdentity?:boolean;schemaChanged?:boolean;throwUpdate?:boolean;multiple?:boolean}={}){
 const query=vi.fn(async(sql:string,_values?:unknown[])=>{
  if(sql.startsWith("SELECT current_database"))return {rows:[{ok:!options.badIdentity}]};
  if(sql.includes("FROM pg_class c"))return {rows:[{oid:"42",name:table,readable:true}]};
  if(sql.includes("FROM pg_index"))return {rows:options.noKey?[]:[{name:"id",type_id:23,position:1,modifier:-1,collation:"0"}]};
  if(sql.includes("has_column_privilege(a.attrelid"))return {rows:[{name:column,type_id:25,position:2,modifier:options.schemaChanged?10:-1,collation:"100"}]};
  if(sql.includes("FROM pg_attribute"))return {rows:[{name:"id",type:"int4",type_id:23,generated:""},{name:column,type:"text",type_id:25,generated:""}]};
  if(sql.startsWith("SELECT ARRAY"))return {rows:[{cells:["7","old"],row_key:"7",row_version:"123",row_tuple:"(0,1)",complete:[false,true]}]};
  if(sql.startsWith("UPDATE ONLY")){if(options.throwUpdate)throw Error("constraint");return {rows:options.stale?[]:options.multiple?[{updated:1},{updated:1}]:[{updated:1}]};}
  return {rows:[]};
 });return {query};
}
async function readToken(c=context()){
 const s=fixture(),page=await browseProjectDatabase(s,identity,{action:"rows",table,offset:0},c);
 if(page.kind!=="rows"||!page.editing?.tokens[0])throw Error("no row token");
 expect(page.editing.columns).toEqual([1]);expect(page.editing.complete).toEqual([[false,true]]);
 return {token:page.editing.tokens[0],c};
}
const request=(token:string,value:string|null="new")=>({action:"update" as const,table,token,column,value});
describe("development record edit",()=>{
 it("binds the read reference to a row and allocation-specific signing key",async()=>{const {token,c}=await readToken();expect(openDatabaseRow(c,token)).toMatchObject({oid:"42",table,keyColumn:"id",keyValue:"7",version:"123",tuple:"(0,1)"});expect(openDatabaseRow(context(2),token)).toBeNull();expect(openDatabaseRow(c,token.slice(0,-1)+(token.endsWith("a")?"b":"a"))).toBeNull();});
 it("rejects extra fields, malformed references, and oversized values",async()=>{const {token}=await readToken();expect(parseDatabaseRecordUpdate(request(token,null))).toEqual(request(token,null));for(const bad of [{...request(token),environment:"production"},{...request(token),table:"_prisma_migrations"},request("invalid"),request(token,"é".repeat(257)),request(token,"a\u0000b"),{...request(token),sql:"DELETE FROM a"}])expect(parseDatabaseRecordUpdate(bad)).toBeNull();});
 it("uses parameterized one-cell UPDATE and reauthorizes before commit",async()=>{const {token,c}=await readToken();const s=fixture(),value="x'; DELETE FROM users;--";expect(await updateProjectDatabaseRecord(s,identity,request(token,value),c)).toEqual({kind:"update",updated:true});const call=s.query.mock.calls.find(([sql])=>sql.startsWith("UPDATE ONLY"))!;expect(call[0]).toContain('UPDATE ONLY public."products""special" SET "name""quoted"=$1::pg_catalog.text');expect(call[0]).not.toContain(value);expect(call[0]).toContain("xmin=$3::pg_catalog.xid AND ctid=$4::pg_catalog.tid");expect(call[1]).toEqual([value,"7","123","(0,1)"]);expect(c.authorize).toHaveBeenCalledTimes(2);expect(s.query.mock.calls.at(-1)?.[0]).toBe("COMMIT");});
 it("uses a SQL NULL rather than a string",async()=>{const {token,c}=await readToken();const s=fixture();await updateProjectDatabaseRecord(s,identity,request(token,null),c);expect(s.query.mock.calls.find(([sql])=>sql.startsWith("UPDATE ONLY"))?.[1]?.[0]).toBeNull();});
 for(const [label,opts] of [["concurrent row change",{stale:true}],["changed schema",{schemaChanged:true}],["lost primary key",{noKey:true}]] as const)it(`refuses ${label} without commit`,async()=>{const {token,c}=await readToken();const s=fixture(opts);expect(await updateProjectDatabaseRecord(s,identity,request(token),c)).toEqual({kind:"update",updated:false});expect(s.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");});
 it("never updates with an invalid or cross-allocation token",async()=>{const {token}=await readToken();const s=fixture();expect(await updateProjectDatabaseRecord(s,identity,request(token),context(2))).toEqual({kind:"update",updated:false});expect(s.query.mock.calls.some(([sql])=>sql.startsWith("UPDATE ONLY"))).toBe(false);});
 for(const [label,opts] of [["wrong login",{badIdentity:true}],["constraint failure",{throwUpdate:true}],["multiple returned rows",{multiple:true}]] as const)it(`rolls back ${label}`,async()=>{const {token,c}=await readToken();const s=fixture(opts);await expect(updateProjectDatabaseRecord(s,identity,request(token),c)).rejects.toThrow();expect(s.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");});
 it("rolls back if allocation authorization changes before commit",async()=>{const {token,c}=await readToken();c.authorize.mockResolvedValueOnce(true).mockResolvedValueOnce(false);const s=fixture();await expect(updateProjectDatabaseRecord(s,identity,request(token),c)).rejects.toThrow();expect(s.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");});
 it("does not expose edit affordances for unsupported primary keys",async()=>{const s=fixture({noKey:true}),page=await browseProjectDatabase(s,identity,{action:"rows",table,offset:0},context());expect(page.kind).toBe("rows");if(page.kind==="rows")expect(page.editing).toBeUndefined();});
});
