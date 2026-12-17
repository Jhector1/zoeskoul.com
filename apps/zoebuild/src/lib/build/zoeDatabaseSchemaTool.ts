import "server-only";
import {createHash} from "node:crypto";
import {validDatabaseIdentifier,type DatabaseBrowseRequest,type DatabaseBrowserResult} from "./projectDatabaseBrowserContract";

/** This binding is not a credential. It freezes the admitted development allocation. */
export function databaseSchemaBinding(ownerId:string,projectId:string,sourceVersion:number,resourceId:string,allocationId:string):string {
 return createHash("sha256").update(JSON.stringify(["zoebuild-agent-database-schema-v1",ownerId,projectId,sourceVersion,resourceId,allocationId])).digest("hex");
}
type SchemaObservation={tables:{name:string;readable:boolean}[];truncated:boolean}|{table:string;columns:{name:string;type:string;preview:boolean}[];columnsTruncated:boolean}|{error:string};
function projectSchema(request:DatabaseBrowseRequest,result:DatabaseBrowserResult):SchemaObservation {
 if(request.action==="tables"&&result.kind==="tables"&&Array.isArray(result.tables)&&result.tables.length<=200&&typeof result.truncated==="boolean"&&result.tables.every(t=>t&&validDatabaseIdentifier(t.name)&&typeof t.readable==="boolean")){
  return {tables:result.tables.map(t=>({name:t.name,readable:t.readable})),truncated:result.truncated};
 }
 if(request.action==="rows"&&request.schemaOnly===true&&result.kind==="rows"&&result.table===request.table&&result.offset===0&&result.more===false&&Array.isArray(result.rows)&&result.rows.length===0&&result.editing===undefined&&result.inserting===undefined&&Array.isArray(result.columns)&&result.columns.length>0&&result.columns.length<=24&&typeof result.columnsTruncated==="boolean"&&result.columns.every(c=>c&&validDatabaseIdentifier(c.name)&&typeof c.type==="string"&&c.type.length>0&&new TextEncoder().encode(c.type).length<=63&&typeof c.preview==="boolean")){
  return {table:result.table,columns:result.columns.map(c=>({name:c.name,type:c.type,preview:c.preview})),columnsTruncated:result.columnsTruncated};
 }
 return {error:"DATABASE_SCHEMA_RESPONSE_INVALID"};
}
/** A server-owned, read-only port. All access uses the canonical browser service.
 * No values, row tokens, database names, secrets or arbitrary SQL reach the model. */
export async function createZoeDatabaseSchemaTool(input:Readonly<{
 observe:()=>Promise<string|null>;
 expectedBinding?:string;
 authorize:()=>Promise<boolean>;
 admitRead:()=>Promise<boolean>;
 read:(request:DatabaseBrowseRequest,binding:string)=>Promise<DatabaseBrowserResult>;
}>){
 const binding=await input.observe().catch(()=>null);
 if(!binding||!/^[a-f0-9]{64}$/.test(binding)||(input.expectedBinding!==undefined&&input.expectedBinding!==binding)||!await input.authorize())return null;
 const assertCurrent=async()=>{if(!await input.authorize()||await input.observe().catch(()=>null)!==binding)throw Error("DATABASE_SCHEMA_SCOPE_CHANGED");};
 const read=async(path:string):Promise<SchemaObservation>=>{
  if(path!==""&&!validDatabaseIdentifier(path))return {error:"DATABASE_SCHEMA_INPUT_INVALID"};
  await assertCurrent();
  if(!await input.admitRead())return {error:"DATABASE_SCHEMA_RATE_LIMITED"};
  const request:DatabaseBrowseRequest=path===""?{action:"tables"}:{action:"rows",table:path,offset:0,schemaOnly:true};
  let response:DatabaseBrowserResult;
  try{response=await input.read(request,binding);}catch{await assertCurrent();return {error:"DATABASE_SCHEMA_UNAVAILABLE"};}
  await assertCurrent();
  return projectSchema(request,response);
 };
 return {binding,assertCurrent,read};
}
