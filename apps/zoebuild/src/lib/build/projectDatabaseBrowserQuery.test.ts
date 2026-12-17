import {describe,expect,it,vi} from "vitest";
import {parseDatabaseBrowseRequest,parseDatabaseBrowserScope} from "./projectDatabaseBrowserContract";
import {browseProjectDatabase} from "./projectDatabaseBrowserQuery";
const identity={database:"zb_db",runtimeRole:"role_r",migrationRole:"role_m"};
const table='orders"; DROP TABLE x;--';
function fixture(overrides:{identity?:boolean;readable?:boolean;swap?:boolean;fail?:boolean}={}){
 let catalogCount=0;
 const query=vi.fn(async(sql:string,values?:unknown[])=>{
  if(sql.startsWith("SELECT current_database"))return {rows:[{ok:overrides.identity!==false}]};
  if(sql.includes("FROM pg_class c")){catalogCount++;return {rows:[{oid:overrides.swap&&catalogCount===2?"2":"1",name:table,readable:overrides.readable!==false}]};}
  if(sql.includes("FROM pg_attribute"))return {rows:[{name:'id"',type:"int4",type_id:23,generated:""},{name:"data",type:"custom",type_id:20000,generated:""},{name:"virtual",type:"text",type_id:25,generated:"v"}]};
  if(sql.startsWith("SELECT ARRAY")){if(overrides.fail)throw Error("private diagnostic");return {rows:Array.from({length:21},(_,i)=>({cells:[String(i),null,null]}))};}
  return {rows:[]};
 });return {query};
}
describe("bounded database browser contract",()=>{
 it("admits only fixed table and row requests",()=>{expect(parseDatabaseBrowseRequest({action:"tables"})).toEqual({action:"tables"});expect(parseDatabaseBrowseRequest({action:"rows",table,offset:20})).toEqual({action:"rows",table,offset:20});for(const value of [{action:"sql",sql:"SELECT 1"},{action:"tables",database:"postgres"},{action:"rows",table:"_prisma_migrations",offset:0},{action:"rows",table:"__drizzle_migrations",offset:0},{action:"rows",table:"a",offset:-20},{action:"rows",table:"a",offset:1},{action:"rows",table:"a",offset:10020},{action:"rows",table:"a\u0000",offset:0},{action:"rows",table:"a".repeat(64),offset:0},{action:"rows",table:"a",offset:0,environment:"production"}])expect(parseDatabaseBrowseRequest(value)).toBeNull();});
 it("rejects arbitrary database bindings and missing owner",()=>{expect(parseDatabaseBrowserScope({ownerId:"owner",projectId:"project",request:{action:"tables"}})).not.toBeNull();expect(parseDatabaseBrowserScope({ownerId:"owner",projectId:"project",request:{action:"tables"},database:"postgres"})).toBeNull();expect(parseDatabaseBrowserScope({ownerId:"",projectId:"project",request:{action:"tables"}})).toBeNull();});
});
describe("private read-only runtime query",()=>{
 it("lists only the allocation's application table catalog",async()=>{const s=fixture();expect(await browseProjectDatabase(s,identity,{action:"tables"})).toEqual({kind:"tables",tables:[{name:table,readable:true}],truncated:false});expect(s.query.mock.calls[0]?.[0]).toBe("BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY");expect(s.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");expect(s.query.mock.calls.find(c=>c[0].includes("FROM pg_class c"))?.[1]).toEqual([identity.migrationRole]);});
 it("quotes identifiers, binds pagination, and never evaluates unsupported types",async()=>{const s=fixture();const result=await browseProjectDatabase(s,identity,{action:"rows",table,offset:20});expect(result.kind).toBe("rows");if(result.kind!=="rows")throw Error();expect(result.rows.length).toBe(20);expect(result.more).toBe(true);expect(result.columns.map(c=>c.preview)).toEqual([true,false,false]);const call=s.query.mock.calls.find(c=>c[0].startsWith("SELECT ARRAY"))!;expect(call[0]).toContain('left("id"""::pg_catalog.text,512)');expect(call[0]).toContain('FROM ONLY public."orders""; DROP TABLE x;--"');expect(call[0]).not.toContain('"data"::');expect(call[0]).not.toContain('"virtual"::');expect(call[1]).toEqual([21,20]);expect(s.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");});
 for(const [name,options] of [["wrong database identity",{identity:false}],["unreadable table",{readable:false}],["changed table identity",{swap:true}]] as const)it(`fails closed for ${name}`,async()=>{const s=fixture(options);await expect(browseProjectDatabase(s,identity,{action:"rows",table,offset:0})).rejects.toThrow();expect(s.query.mock.calls.some(c=>c[0].startsWith("SELECT ARRAY"))).toBe(false);expect(s.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");});
 it("rolls back on a query failure",async()=>{const s=fixture({fail:true});await expect(browseProjectDatabase(s,identity,{action:"rows",table,offset:0})).rejects.toThrow();expect(s.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");});
});

it("validates bounded search, exact filters and sort with no SQL escape hatch",()=>{
 const query={search:"x'%;--",filter:{column:"id",operator:"equals",value:"7"},sort:{column:"id",direction:"desc"}};
 expect(parseDatabaseBrowseRequest({action:"rows",table,offset:0,query})).toEqual({action:"rows",table,offset:0,query});
 for(const bad of [{search:""},{search:"a".repeat(257)},{sql:"SELECT 1"},{filter:{column:"id",operator:"raw",value:"x"}},{sort:{column:"id",direction:"desc; DROP"}},{filter:{column:"id",operator:"is-null",value:"x"}},{search:"\u0000"}])expect(parseDatabaseBrowseRequest({action:"rows",table,offset:0,query:bad})).toBeNull();
});
it("binds filter values and sorts by verified native types only",async()=>{
 const s=fixture(),term="7'; DROP TABLE x;--";
 await browseProjectDatabase(s,identity,{action:"rows",table,offset:0,query:{filter:{column:'id"',operator:"equals",value:term},sort:{column:'id"',direction:"desc"}}});
 const call=s.query.mock.calls.find(c=>c[0].startsWith("SELECT ARRAY"))!;
 expect(call[0]).toContain('ORDER BY "id""" DESC NULLS LAST, ctid');expect(call[0]).not.toContain(term);expect(call[1]).toEqual([21,0,term]);
 for(const column of ["data","virtual","missing"]){const denied=fixture();await expect(browseProjectDatabase(denied,identity,{action:"rows",table,offset:0,query:{sort:{column,direction:"asc"}}})).rejects.toThrow();expect(denied.query.mock.calls.some(c=>c[0].startsWith("SELECT ARRAY"))).toBe(false);}
});

it("does not bind an unused search value when no supported text columns exist",async()=>{
 const s=fixture();await browseProjectDatabase(s,identity,{action:"rows",table,offset:0,query:{search:"nothing"}});
 const call=s.query.mock.calls.find(c=>c[0].startsWith("SELECT ARRAY"))!;expect(call[0]).toContain("WHERE false");expect(call[1]).toEqual([21,0]);
});

it("admits only catalog-only schema requests for the agent allocation binding",()=>{
 const request={action:"rows",table,offset:0,schemaOnly:true};const scope={ownerId:"owner",projectId:"project",schemaBinding:"a".repeat(64)};
 expect(parseDatabaseBrowseRequest(request)).toEqual(request);expect(parseDatabaseBrowserScope({...scope,request})).toEqual({...scope,request});
 for(const bad of [{...request,offset:20},{...request,schemaOnly:false},{...request,query:{search:"private"}}])expect(parseDatabaseBrowseRequest(bad)).toBeNull();
 expect(parseDatabaseBrowserScope({...scope,request:{action:"rows",table,offset:0}})).toBeNull();expect(parseDatabaseBrowserScope({...scope,schemaBinding:"wrong",request})).toBeNull();
});
it("schema inspection never selects application records or derives mutation tokens",async()=>{
 const s=fixture();expect(await browseProjectDatabase(s,identity,{action:"rows",table,offset:0,schemaOnly:true},{key:Buffer.alloc(32),authorize:async()=>true})).toEqual({kind:"rows",table,columns:[{name:'id"',type:"int4",preview:true},{name:"data",type:"custom",preview:false},{name:"virtual",type:"text",preview:false}],rows:[],offset:0,more:false,columnsTruncated:false});
 expect(s.query.mock.calls.some(c=>c[0].startsWith("SELECT ARRAY")||c[0].includes("pg_index"))).toBe(false);expect(s.query.mock.calls.at(-1)?.[0]).toBe("ROLLBACK");
});

it("compiles bounded numeric comparisons against verified built-in numeric types",async()=>{
 for(const [operator,sql] of [["lt","<"],["lte","<="],["gt",">"],["gte",">="]] as const){
  const s=fixture();await browseProjectDatabase(s,identity,{action:"rows",table,offset:0,query:{filter:{column:'id"',operator,value:"-12.50"}}});
  const call=s.query.mock.calls.find(c=>c[0].startsWith("SELECT ARRAY"))!;expect(call[0]).toContain(`::pg_catalog.numeric) ${sql} ($3::pg_catalog.text::pg_catalog.numeric)`);expect(call[1]).toEqual([21,0,"-12.50"]);expect(call[0]).not.toContain("-12.50");
 }
 for(const value of ["NaN","Infinity","1e9","1; DROP","1 ","1".repeat(65)])expect(parseDatabaseBrowseRequest({action:"rows",table,offset:0,query:{filter:{column:'id"',operator:"gt",value}}})).toBeNull();
 const denied=fixture();await expect(browseProjectDatabase(denied,identity,{action:"rows",table,offset:0,query:{filter:{column:"data",operator:"gt",value:"10"}}})).rejects.toThrow();expect(denied.query.mock.calls.some(c=>c[0].startsWith("SELECT ARRAY"))).toBe(false);
});


it("accepts only an explicit production read envelope, never development edit or AI tokens",()=>{
 const scope={ownerId:"owner",projectId:"project",environment:"production",request:{action:"rows",table:"Products",offset:0,query:{filter:{column:"id",operator:"gt",value:"7"}}}};
 expect(parseDatabaseBrowserScope(scope)).toEqual(scope);
 expect(parseDatabaseBrowserScope({...scope,request:{action:"tables"}})).toEqual({...scope,request:{action:"tables"}});
 for(const bad of [{environment:"development"},{environment:"verification"},{allocationId:"a".repeat(32)},{deploymentId:"other"},{recordQueryBinding:"a".repeat(64)},{schemaBinding:"a".repeat(64)},{recordCommandBinding:"a".repeat(64)},{request:{action:"rows",table:"Products",offset:0,schemaOnly:true}},{request:{action:"rows",table:"Products",offset:0,prepareInsert:true}},{request:{action:"rows",table:"Products",offset:0,prepareTarget:{keyColumn:"id",keyValue:"7"}}},{request:{action:"delete",table:"Products",token:"abc."+"a".repeat(64)}},{request:{action:"insert",table:"Products",token:"abc."+"a".repeat(64),values:[]}},{request:{action:"update",table:"Products",token:"abc."+"a".repeat(64),column:"name",value:"new"}}])expect(parseDatabaseBrowserScope({...scope,...bad})).toBeNull();
});

it("accepts only manual edit-mode reads and confirmed production mutations",()=>{
 const base={ownerId:"owner",projectId:"project",environment:"production"};
 const rows={action:"rows",table:"Products",offset:0},token="abc."+"a".repeat(64),update={action:"update",table:"Products",column:"name",token,value:"changed"},del={action:"delete",table:"Products",token};
 for(const valid of [{...base,editMode:true,request:rows},{...base,confirmed:true,request:update},{...base,confirmed:true,request:del},{...base,confirmed:true,request:{action:"insert",table:"Products",token,values:[]}}])expect(parseDatabaseBrowserScope(valid)).toEqual(valid);
 for(const invalid of [{...base,request:update},{...base,editMode:true,request:update},{...base,confirmed:true,request:rows},{...base,confirmed:false,request:del},{...base,request:{action:"insert",table:"Products",token,values:[]}},{...base,confirmed:true,recordCommandBinding:"a".repeat(64),request:del},{...base,editMode:true,request:{...rows,prepareTarget:{keyColumn:"id",keyValue:"7"}}}])expect(parseDatabaseBrowserScope(invalid)).toBeNull();
});
