import {createHash,createHmac,randomBytes,timingSafeEqual} from "node:crypto";
import type {AdminSession} from "@zoeskoul/db";
import {validDatabaseIdentifier,type DatabaseRecordInsert,type DatabaseRecordDelete,type DatabaseInsertPage} from "./projectDatabaseBrowserContract";
import {DATABASE_MUTATION_TYPES,databaseEditMetadata,openDatabaseRow,quoteDatabaseIdentifier as q,requireDatabaseBrowser as need,type DatabaseEditContext} from "./projectDatabaseRecordEdit";
import {automaticInsertValue,automaticValueSql} from "./projectDatabaseAutomaticValues";
// Delete exactly one ordinary row. Inbound FKs are refused even when they
// would restrict rather than cascade; no implicit changes to other records.
export async function canDeleteDatabaseRow(s:AdminSession,oid:string):Promise<boolean>{
 const result=await s.query(`SELECT has_table_privilege($1::oid,'DELETE') AND NOT EXISTS(SELECT 1 FROM pg_constraint WHERE contype='f' AND confrelid=$1::oid) AS allowed`,[oid]);
 return result.rows.length===1&&result.rows[0]?.allowed===true;
}
export async function deleteDatabaseRow(s:AdminSession,oid:string,name:string,r:DatabaseRecordDelete,c:DatabaseEditContext):Promise<boolean>{
 const row=openDatabaseRow(c,r.token);if(!row||row.oid!==oid||row.table!==r.table)return false;
 const meta=await databaseEditMetadata(s,oid);if(!meta||meta.schema!==row.schema||meta.key.name!==row.keyColumn||!await canDeleteDatabaseRow(s,oid))return false;
 if(c.production){need(c.claimRowMutation);if(!await c.claimRowMutation!(r))return false;need(await c.authorize());}
 const result=await s.query(`DELETE FROM ONLY ${name} WHERE ${q(meta.key.name)}=$1::pg_catalog.${meta.key.type} AND xmin=$2::pg_catalog.xid AND ctid=$3::pg_catalog.tid RETURNING 1 AS changed`,[row.keyValue,row.version,row.tuple]);
 need(result.rows.length<=1&&result.rows.every(v=>v.changed===1));return result.rows.length===1;
}
type InsertMeta={schema:string;columns:DatabaseInsertPage["columns"]};
async function insertMetadata(s:AdminSession,oid:string):Promise<InsertMeta|null>{
 const safe=await s.query(`SELECT NOT c.relhasrules AND NOT EXISTS(SELECT 1 FROM pg_inherits h WHERE h.inhrelid=c.oid OR h.inhparent=c.oid) AND NOT EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal) AS allowed FROM pg_class c WHERE c.oid=$1::oid`,[oid]);
 if(safe.rows.length!==1||safe.rows[0]?.allowed!==true)return null;
 const {rows}=await s.query(`SELECT a.attname AS name,a.atttypid::integer AS type_id,a.attnum::integer AS position,a.atttypmod AS modifier,a.attnotnull AS required,a.attgenerated::text AS generated,a.attidentity::text AS identity,a.attcollation::text AS collation,has_column_privilege(a.attrelid,a.attnum,'INSERT') AS writable,pg_get_expr(d.adbin,d.adrelid) AS default_expr,EXISTS(SELECT 1 FROM pg_catalog.pg_index i WHERE i.indrelid=a.attrelid AND i.indisprimary AND i.indisvalid AND i.indisready AND i.indnkeyatts=1 AND i.indkey[0]=a.attnum) AS single_primary,EXISTS(SELECT 1 FROM pg_catalog.pg_index i WHERE i.indrelid=a.attrelid AND i.indisunique AND a.attnum=ANY(i.indkey)) AS key_column,EXISTS(SELECT 1 FROM pg_constraint f WHERE f.contype='f' AND f.conrelid=a.attrelid AND a.attnum=ANY(f.conkey)) AS foreign_key FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=$1::oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum LIMIT 25`,[oid]);
 if(!rows.length||rows.length>24)return null;
 const columns:InsertMeta["columns"]=[];
 for(const r of rows){
  if(!validDatabaseIdentifier(r.name)||typeof r.type_id!=="number"||typeof r.required!=="boolean"||typeof r.generated!=="string"||typeof r.identity!=="string"||!(r.default_expr===null||typeof r.default_expr==="string"))return null;
  const defaulted=r.default_expr!==null||r.generated!==""||r.identity!=="";
  const type=DATABASE_MUTATION_TYPES[r.type_id];
  if(r.writable!==true||!type||r.generated!==""||r.identity!==""){if(r.required&&!defaulted)return null;continue;}
  const automatic=automaticInsertValue(r);
  columns.push({name:r.name,type,required:r.required&&!defaulted&&!automatic,nullable:!r.required,defaulted,...(automatic?{automatic}:{}),...(r.foreign_key===true?{reference:true as const}:{})});
 }
 if(!columns.length)return null;
 // Preserve old fingerprints for tables without newly managed values.
 const original=rows.map(({single_primary:_p,key_column:_k,foreign_key:_f,...r})=>r);
 return {schema:createHash("sha256").update(JSON.stringify(columns.some(c=>c.automatic)?["automatic-values-v1",rows,columns]:original)).digest("hex"),columns};
}
function insertToken(c:DatabaseEditContext,oid:string,table:string,schema:string){
 const payload=Buffer.from(JSON.stringify([oid,table,schema])).toString("base64url");return payload+"."+createHmac("sha256",c.key).update("zoebuild-db-insert-v1\0"+payload).digest("hex");
}
// Production tokens are short-lived and single-dispatch. Development retains
// its existing token format, including already admitted durable chat commands.
const PRODUCTION_INSERT_TTL_MS=15*60*1000;
function productionInsertToken(c:DatabaseEditContext,oid:string,table:string,schema:string):string{
 const payload=Buffer.from(JSON.stringify([oid,table,schema,randomBytes(16).toString("hex"),Date.now()+PRODUCTION_INSERT_TTL_MS])).toString("base64url");
 return payload+"."+createHmac("sha256",c.key).update("zoebuild-production-insert-v1\0"+payload).digest("hex");
}
function validProductionInsertToken(c:DatabaseEditContext,token:string,oid:string,table:string,schema:string):boolean{
 if(token.length>1024||! /^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(token))return false;
 const [payload,mac]=token.split(".") as [string,string];
 if(!timingSafeEqual(createHmac("sha256",c.key).update("zoebuild-production-insert-v1\0"+payload).digest(),Buffer.from(mac,"hex")))return false;
 try{
  const v:unknown=JSON.parse(Buffer.from(payload,"base64url").toString("utf8")),now=Date.now();
  return Array.isArray(v)&&v.length===5&&v[0]===oid&&v[1]===table&&v[2]===schema&&typeof v[3]==="string"&&/^[a-f0-9]{32}$/.test(v[3])&&Number.isSafeInteger(v[4])&&v[4]>now&&v[4]<=now+PRODUCTION_INSERT_TTL_MS;
 }catch{return false;}
}
export async function databaseInsertPage(s:AdminSession,oid:string,table:string,c:DatabaseEditContext):Promise<DatabaseInsertPage|undefined>{
 if(c.production&&!c.claimInsert)return undefined;
 const meta=await insertMetadata(s,oid);if(!meta)return undefined;
 return {token:c.production?productionInsertToken(c,oid,table,meta.schema):insertToken(c,oid,table,meta.schema),columns:meta.columns};
}
export async function insertDatabaseRow(s:AdminSession,oid:string,name:string,r:DatabaseRecordInsert,c:DatabaseEditContext):Promise<boolean>{
 const meta=await insertMetadata(s,oid);if(!meta)return false;
 if(c.production){if(!c.claimInsert||!validProductionInsertToken(c,r.token,oid,r.table,meta.schema))return false;}
 else {const actual=Buffer.from(r.token),expected=Buffer.from(insertToken(c,oid,r.table,meta.schema));if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return false;}
 const fields=new Map(meta.columns.map(v=>[v.name,v]));const supplied=new Set(r.values.map(v=>v.column));
 if(supplied.size!==r.values.length||meta.columns.some(v=>v.required&&!supplied.has(v.name)))return false;
 for(const v of r.values){const field=fields.get(v.column);if(!field||v.value===null&&!field.nullable)return false;}
 // Reserve the signed token durably before the first INSERT can be issued.
 // An unknown outcome consumes the token permanently; never auto-replay.
 if(c.production){if(!validProductionInsertToken(c,r.token,oid,r.table,meta.schema)||!await c.claimInsert!(r))return false;need(await c.authorize());}
 // Defaults and database constraints retain their ordinary application semantics.
 const names=r.values.map(v=>q(v.column)),expressions=r.values.map((v,i)=>`$${i+1}::pg_catalog.${fields.get(v.column)!.type}`);
 for(const field of meta.columns)if(field.automatic&&!supplied.has(field.name)){names.push(q(field.name));expressions.push(automaticValueSql(field.automatic,field.type));}
 const sql=names.length?`INSERT INTO ${name} (${names.join(",")}) VALUES (${expressions.join(",")}) RETURNING 1 AS changed`:`INSERT INTO ${name} DEFAULT VALUES RETURNING 1 AS changed`;
 const result=await s.query(sql,r.values.map(v=>v.value));need(result.rows.length===1&&result.rows[0]?.changed===1);return true;
}
