import {describe,it,expect,vi} from "vitest";
import {browseProjectDatabase} from "./projectDatabaseBrowserQuery";
import {openDatabaseRow} from "./projectDatabaseRecordEdit";
const identity={database:"app_db",runtimeRole:"app_r",migrationRole:"app_m"},table='orders"test',keyColumn='id"',keyValue="literal ' ; --";
const editing={key:Buffer.alloc(32,9),authorize:async()=>true};
const target={action:"rows" as const,table,offset:0,prepareTarget:{keyColumn,keyValue}};
function fixture(match=true){
 const query=vi.fn(async(sql:string,_params?:unknown[]):Promise<{rows:Record<string,unknown>[]} >=>{
  if(sql.startsWith("SELECT current_database"))return {rows:[{ok:true}]};
  if(sql.includes("FROM pg_class c"))return {rows:[{oid:"42",name:table,readable:true}]};
  if(sql.includes("FROM pg_index"))return {rows:[{name:keyColumn,type_id:25,position:1,modifier:-1,collation:"100"}]};
  if(sql.includes("FROM pg_attribute")&&sql.includes("has_column_privilege"))return {rows:[{name:"data",type_id:25,position:2,modifier:-1,collation:"100"}]};
  if(sql.includes("FROM pg_attribute"))return {rows:[{name:keyColumn,type:"text",type_id:25,generated:""},{name:"data",type:"text",type_id:25,generated:""}]};
  if(sql.includes("AS row_key"))return {rows:match?[{row_key:keyValue,row_version:"7",row_tuple:"(0,1)"}]:[]};
  return {rows:[]};
 });return {query};
}
describe("private exact-key row preparation",()=>{
 it("binds literal keys, quotes identifiers, returns only a signed tuple reference and rolls back",async()=>{
  const s=fixture(),page=await browseProjectDatabase(s,identity,target,editing);
  if(page.kind!=="rows"||!page.target)throw Error("TARGET_REQUIRED");
  expect(page.rows).toEqual([]);expect(page.editing).toBeUndefined();expect(page.inserting).toBeUndefined();
  expect(openDatabaseRow(editing,page.target.token)).toMatchObject({oid:"42",table,keyColumn,keyValue,version:"7",tuple:"(0,1)"});
  const call=s.query.mock.calls.find(c=>c[0].includes("AS row_key"))!;
  expect(call[0]).toContain('FROM ONLY public."orders""test" WHERE "id"""=$1::pg_catalog.text');expect(call[0]).not.toContain(keyValue);expect(call[0]).not.toContain('"data"');expect(call[1]).toEqual([keyValue,keyValue]);
  expect(s.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
 });
 it("rejects a non-primary-key selector before any tuple lookup",async()=>{
  const s=fixture();await expect(browseProjectDatabase(s,identity,{...target,prepareTarget:{keyColumn:"data",keyValue}},editing)).rejects.toThrow("DATABASE_BROWSER_UNAVAILABLE");
  expect(s.query.mock.calls.some(c=>c[0].includes("AS row_key"))).toBe(false);expect(s.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
 });
 it("returns no token for a missing record and no existing record data",async()=>{
  const s=fixture(false),page=await browseProjectDatabase(s,identity,target,editing);if(page.kind!=="rows")throw Error("ROWS_REQUIRED");expect(page.target).toBeUndefined();expect(page.rows).toEqual([]);
 });
});
