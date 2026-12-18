import {expect,it} from "vitest";
import {automaticInsertValue,automaticUpdatedColumn,automaticValueSql} from "./projectDatabaseAutomaticValues";
import {databaseInsertPage,insertDatabaseRow} from "./projectDatabaseRecordCrud";
import {databaseEditMetadata,sealDatabaseRow,updateDatabaseCell} from "./projectDatabaseRecordEdit";
import {databaseReferenceChoices} from "./projectDatabaseReferenceChoices";
import {parseDatabaseBrowseRequest,parseDatabaseBrowserScope,parseDatabaseRecordUpdate,parseProductionDatabaseBrowserRequest} from "./projectDatabaseBrowserContract";
const field=(name:string,type_id:number,more:Record<string,unknown>={})=>({name,type_id,position:1,modifier:-1,collation:"0",required:true,default_expr:null,generated:"",identity:"",writable:true,single_primary:false,key_column:false,foreign_key:false,...more});
const id=field("id",2950,{single_primary:true,key_column:true}),created=field("createdAt",1184,{default_expr:"now()"}),updated=field("updatedAt",1184),name=field("name",25),fk=field("productId",2950,{foreign_key:true});
const context={key:Buffer.alloc(32,5),authorize:async()=>true};
it("generates only missing conventional keys and timestamps",()=>{
 expect(automaticInsertValue(id)).toBe("uuid");expect(automaticInsertValue(updated)).toBe("timestamp");expect(automaticInsertValue(created)).toBeUndefined();
 for(const row of [fk,name,{...id,foreign_key:true},{...id,single_primary:false},{...id,default_expr:"gen_random_uuid()"},{...id,required:false},{...updated,key_column:true},{...updated,writable:false},{...updated,generated:"s"},{...updated,type_id:25}])expect(automaticInsertValue(row)).toBeUndefined();
 expect(automaticValueSql("timestamp","timestamp")).toContain("timezone('UTC'");expect(()=>automaticValueSql("uuid","text")).toThrow();
 expect(automaticUpdatedColumn([updated])).toBe("updatedAt");expect(automaticUpdatedColumn([updated,{...updated,name:"updated_at"}])).toBeUndefined();
});
it("generates server-side values while preserving real defaults and FK input",async()=>{
 const calls:{sql:string;values?:unknown[]}[]=[];const session={query:async(sql:string,values?:unknown[])=>{calls.push({sql,values});return {rows:sql.includes("AS allowed")?[{allowed:true}]:sql.includes("LEFT JOIN pg_attrdef")?[id,created,updated,name,fk]:sql.startsWith("INSERT INTO")?[{changed:1}]:[]};}};
 const page=await databaseInsertPage(session,"42","Product",context);if(!page)throw Error("missing page");
 expect(page.columns).toMatchObject([{name:"id",automatic:"uuid",required:false},{name:"createdAt",defaulted:true,required:false},{name:"updatedAt",automatic:"timestamp",required:false},{name:"name",required:true},{name:"productId",required:true,reference:true}]);
 expect(await insertDatabaseRow(session,"42",'public."Product"',{action:"insert",table:"Product",token:page.token,values:[{column:"name",value:"A"}]},context)).toBe(false);
 const values=[{column:"name",value:"A"},{column:"productId",value:"known-key"}];expect(await insertDatabaseRow(session,"42",'public."Product"',{action:"insert",table:"Product",token:page.token,values},context)).toBe(true);
 const write=calls.find(v=>v.sql.startsWith("INSERT INTO"))!;expect(write.sql).toContain('("name","productId","id","updatedAt")');expect(write.sql).toContain("pg_catalog.gen_random_uuid(),pg_catalog.statement_timestamp()");expect(write.sql).not.toContain('"createdAt"');expect(write.values).toEqual(["A","known-key"]);
});
it("updates audit timestamp in the same bounded write",async()=>{
 const calls:string[]=[];const session={query:async(sql:string)=>{calls.push(sql);return {rows:sql.includes("FROM pg_index")?[{name:"id",type_id:2950}]:sql.includes("has_column_privilege(a.attrelid")?[updated,name,fk]:sql.startsWith("UPDATE ONLY")?[{updated:1}]:[]};}};
 const meta=await databaseEditMetadata(session,"42");if(!meta)throw Error("missing metadata");expect(meta.automaticUpdatedAt).toBe("updatedAt");expect(meta.referenceColumns).toEqual(["productId"]);
 const token=sealDatabaseRow(context,{oid:"42",table:"Product",keyColumn:"id",keyValue:"id",version:"12",tuple:"(0,1)",schema:meta.schema})!;
 const request={action:"update" as const,table:"Product",token,column:"name",value:"B",touchUpdatedAt:true as const};expect(parseDatabaseRecordUpdate(request)).toEqual(request);
 expect(await updateDatabaseCell(session,"42",'public."Product"',request,context)).toBe(true);expect(calls.find(v=>v.startsWith("UPDATE ONLY"))).toContain('"updatedAt"=pg_catalog.statement_timestamp()');
 expect(await updateDatabaseCell(session,"42",'public."Product"',{...request,column:"updatedAt"},context)).toBe(false);
});
const request={action:"rows",table:"Sale",offset:0,referenceColumn:"productId",referenceSearch:"Chair",referenceValue:"id-25"} as const;
it("bounds FK lookups and prevents arbitrary relation or AI query selection",()=>{
 expect(parseDatabaseBrowseRequest(request)).toEqual(request);expect(parseDatabaseBrowseRequest({...request,targetTable:"Secret"})).toBeNull();expect(parseDatabaseBrowseRequest({...request,referenceValue:"x".repeat(513)})).toBeNull();expect(parseDatabaseBrowseRequest({...request,referenceSearch:""})).toBeNull();expect(parseDatabaseBrowseRequest({...request,query:{search:"Chair"}})).toBeNull();
 expect(parseProductionDatabaseBrowserRequest({environment:"production",request})).toBeNull();expect(parseProductionDatabaseBrowserRequest({environment:"production",editMode:true,request})).toMatchObject({request});expect(parseDatabaseBrowserScope({ownerId:"user",projectId:"project",request,recordQueryBinding:"a".repeat(64)})).toBeNull();
});
function referenceFixture(mode="normal"){
 const calls:{sql:string;values?:unknown[]}[]=[];let reads=0;
 const row={oid:"99",table_name:'Product"Catalog',key_name:"id",type_id:2950};
 const session={query:async(sql:string,values?:unknown[])=>{calls.push({sql,values});if(sql.includes("FROM pg_catalog.pg_constraint f")){reads++;return {rows:mode==="none"?[]:mode==="multiple"?[row,row]:[{...row,...(mode==="changed"&&reads===2?{oid:"100"}:{})}]};}if(sql.includes("FROM pg_catalog.pg_attribute WHERE"))return {rows:mode==="no-label"?[]:[{name:"name"}]};if(sql.includes("LIMIT 2"))return {rows:[{value:"id-25",label:"Outside current page"}]};return {rows:Array.from({length:21},(_,i)=>({value:`id-${i}`,label:mode==="no-label"?null:`Chair ${i}`}))};}};
 const lock=async(table:string)=>{expect(table).toBe(row.table_name);return {oid:mode==="wrong-lock"?"100":"99",name:'public."Product""Catalog"'};};return {session,lock,calls};
}
it("reads bounded labelled choices and resolves an existing selected key",async()=>{
 const f=referenceFixture();const result=await databaseReferenceChoices(f.session,{oid:"42",column:"productId",migrationRole:"migration",offset:20,search:"x'; DROP",selected:"id-25"},f.lock);
 expect(result?.table).toBe('Product"Catalog');expect(result?.labelColumn).toBe("name");expect(result?.options).toHaveLength(20);expect(result?.more).toBe(true);expect(result?.selected).toEqual({value:"id-25",label:"Outside current page"});const read=f.calls.find(v=>v.sql.includes("LIMIT $1 OFFSET $2"))!;expect(read.values).toEqual([21,20,"x'; DROP"]);expect(read.sql).not.toContain("x'; DROP");expect(read.sql).toContain('FROM ONLY public."Product""Catalog"');
});
it("rejects changed/ambiguous relations, and uses the real key as fallback label",async()=>{
 for(const mode of ["none","multiple"]){const f=referenceFixture(mode);expect(await databaseReferenceChoices(f.session,{oid:"42",column:"productId",migrationRole:"migration",offset:0},f.lock)).toBeUndefined();expect(f.calls).toHaveLength(1);}
 for(const mode of ["wrong-lock","changed"]){const f=referenceFixture(mode);await expect(databaseReferenceChoices(f.session,{oid:"42",column:"productId",migrationRole:"migration",offset:0},f.lock)).rejects.toThrow();}
 const f=referenceFixture("no-label"),result=await databaseReferenceChoices(f.session,{oid:"42",column:"productId",migrationRole:"migration",offset:0},f.lock);expect(result?.options[0]).toEqual({value:"id-0",label:"id-0"});
});
