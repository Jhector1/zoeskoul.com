import {createHash,createHmac,timingSafeEqual} from "node:crypto";
import type {AdminSession} from "@zoeskoul/db";
import {DATABASE_EDIT_VALUE_BYTES,validDatabaseIdentifier,type DatabaseRecordUpdate,type DatabaseRecordInsert,type DatabaseRecordDelete} from "./projectDatabaseBrowserContract";
import {automaticUpdatedColumn,automaticValueSql} from "./projectDatabaseAutomaticValues";
export type DatabaseMutationOutcome="committed"|"rolled_back";
export type ProductionTransactionProof={xid:string;pid:number;started:string;postmaster:string};
export type DatabaseEditContext={key:Buffer;authorize:()=>Promise<boolean>;production?:true;claimInsert?:(request:DatabaseRecordInsert,proof?:ProductionTransactionProof)=>Promise<boolean>;claimRowMutation?:(request:DatabaseRecordUpdate|DatabaseRecordDelete,proof?:ProductionTransactionProof)=>Promise<boolean>;onOutcome?:(outcome:DatabaseMutationOutcome)=>Promise<void>;recoverSameSessionOutcome?:true;requireDurableTransactionProof?:true};
export const quoteDatabaseIdentifier=(name:string)=>'"'+name.replaceAll('"','""')+'"';
export const requireDatabaseBrowser=(ok:unknown)=>{if(!ok)throw Error("DATABASE_BROWSER_UNAVAILABLE");};
const q=quoteDatabaseIdentifier,need=requireDatabaseBrowser;
// Never cast to names supplied by the browser or to user-defined types.
export const DATABASE_MUTATION_TYPES:Readonly<Record<number,string>>={16:"bool",20:"int8",21:"int2",23:"int4",25:"text",114:"json",700:"float4",701:"float8",1043:"varchar",1082:"date",1083:"time",1114:"timestamp",1184:"timestamptz",1700:"numeric",2950:"uuid",3802:"jsonb"};
const KEY_TYPES=new Set([20,21,23,25,1043,2950]);
export type EditMetadata={key:{name:string;type:string};columns:Map<string,string>;schema:string;automaticUpdatedAt?:string;referenceColumns?:string[]};
/** Restrict the initial editor to ordinary tables with a single built-in PK,
 * no inheritance, user triggers or rules. Never edit keys, generated/identity
 * columns, or referenced foreign-key target columns. */
export async function databaseEditMetadata(session:AdminSession,oid:string):Promise<EditMetadata|null>{
 const keys=await session.query(`SELECT a.attname AS name,a.atttypid::integer AS type_id,a.attnum::integer AS position,a.atttypmod AS modifier,a.attcollation::text AS collation
 FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=i.indkey[0]
 JOIN pg_class c ON c.oid=i.indrelid
 WHERE i.indrelid=$1::oid AND i.indisprimary AND i.indisvalid AND i.indisready AND i.indnkeyatts=1
 AND NOT c.relhasrules AND NOT EXISTS(SELECT 1 FROM pg_inherits h WHERE h.inhrelid=c.oid OR h.inhparent=c.oid)
 AND NOT EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal)
 AND has_column_privilege(c.oid,a.attnum,'SELECT')`,[oid]);
 const k=keys.rows[0];if(keys.rows.length!==1||!k||!validDatabaseIdentifier(k.name)||typeof k.type_id!=="number"||!KEY_TYPES.has(k.type_id))return null;
 const cols=await session.query(`SELECT a.attname AS name,a.atttypid::integer AS type_id,a.attnum::integer AS position,a.atttypmod AS modifier,a.attcollation::text AS collation,a.attnotnull AS required,EXISTS(SELECT 1 FROM pg_catalog.pg_index i WHERE i.indrelid=a.attrelid AND i.indisunique AND a.attnum=ANY(i.indkey)) AS key_column,EXISTS(SELECT 1 FROM pg_constraint f WHERE f.contype='f' AND ((f.conrelid=a.attrelid AND a.attnum=ANY(f.conkey)) OR (f.confrelid=a.attrelid AND a.attnum=ANY(f.confkey)))) AS foreign_key FROM pg_attribute a
 WHERE a.attrelid=$1::oid AND a.attnum>0 AND NOT a.attisdropped AND a.attgenerated='' AND a.attidentity=''
 AND a.attname<>$2 AND has_column_privilege(a.attrelid,a.attnum,'UPDATE') AND has_column_privilege(a.attrelid,a.attnum,'SELECT')
 AND NOT EXISTS(SELECT 1 FROM pg_constraint f WHERE f.contype='f' AND f.confrelid=a.attrelid AND a.attnum=ANY(f.confkey)) ORDER BY a.attnum LIMIT 25`,[oid,k.name]);
 const columns=new Map<string,string>();for(const c of cols.rows){if(validDatabaseIdentifier(c.name)&&typeof c.type_id==="number"&&DATABASE_MUTATION_TYPES[c.type_id])columns.set(c.name,DATABASE_MUTATION_TYPES[c.type_id]!);}
 const automaticUpdatedAt=automaticUpdatedColumn(cols.rows);
 const referenceColumns=cols.rows.filter(r=>r.foreign_key===true&&typeof r.name==="string"&&columns.has(r.name)).map(r=>r.name as string);
 const original=cols.rows.map(({required:_r,key_column:_k,foreign_key:_f,...c})=>c);
 const schema=createHash("sha256").update(JSON.stringify(automaticUpdatedAt?["automatic-values-v1",k,cols.rows,automaticUpdatedAt]:[k,original])).digest("hex");
 return columns.size?{key:{name:k.name,type:DATABASE_MUTATION_TYPES[k.type_id]!},columns,schema,...(automaticUpdatedAt?{automaticUpdatedAt}:{}),...(referenceColumns.length?{referenceColumns}:{})}:null;
}
type RowIdentity={oid:string;table:string;keyColumn:string;keyValue:string;version:string;tuple:string;schema:string};
const validIdentity=(r:RowIdentity)=>/^\d{1,10}$/.test(r.oid)&&validDatabaseIdentifier(r.table)&&validDatabaseIdentifier(r.keyColumn)&&typeof r.keyValue==="string"&&Buffer.byteLength(r.keyValue)<=128&&!r.keyValue.includes("\u0000")&&/^\d{1,10}$/.test(r.version)&&/^\(\d{1,10},\d{1,5}\)$/.test(r.tuple)&&/^[a-f0-9]{64}$/.test(r.schema);
export function sealDatabaseRow(context:DatabaseEditContext,r:RowIdentity):string|null{
 if(!validIdentity(r))return null;
 const payload=Buffer.from(JSON.stringify(r)).toString("base64url");
 const token=payload+"."+createHmac("sha256",context.key).update("zoebuild-db-row-v1\0"+payload).digest("hex");return token.length<=1024?token:null;
}
export function openDatabaseRow(context:DatabaseEditContext,token:string):RowIdentity|null{
 if(token.length>1024||! /^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(token))return null;
 const [payload,mac]=token.split(".") as [string,string];const expected=createHmac("sha256",context.key).update("zoebuild-db-row-v1\0"+payload).digest();
 if(!timingSafeEqual(expected,Buffer.from(mac,"hex")))return null;
 try{const r=JSON.parse(Buffer.from(payload,"base64url").toString("utf8")) as RowIdentity;return r&&validIdentity(r)?r:null;}catch{return null;}
}
/** Called only under the exact table lock in the verified read-write runtime
 * transaction. One parameterized UPDATE; no retry after ambiguous commit. */
export async function updateDatabaseCell(session:AdminSession,oid:string,name:string,request:DatabaseRecordUpdate,context:DatabaseEditContext):Promise<boolean>{
 const row=openDatabaseRow(context,request.token);if(!row||row.oid!==oid||row.table!==request.table)return false;
 const metadata=await databaseEditMetadata(session,oid),type=metadata?.columns.get(request.column);
 if(!metadata||metadata.schema!==row.schema||metadata.key.name!==row.keyColumn)return false;
 need(type);
 const key=metadata!.key;
 const audit=metadata.automaticUpdatedAt;
 if(request.touchUpdatedAt&&(!audit||audit===request.column||!metadata.columns.has(audit)))return false;
 const touch=request.touchUpdatedAt&&audit?`, ${q(audit)}=${automaticValueSql("timestamp",metadata.columns.get(audit)!)}`:"";
 // Also enforce the full-value size bound on the current row, so a truncated
 // read preview cannot be used to overwrite a large existing field.
 if(context.production){need(context.claimRowMutation);if(!await context.claimRowMutation!(request))return false;need(await context.authorize());}
 const column=q(request.column);
 const result=await session.query(`UPDATE ONLY ${name} SET ${column}=$1::pg_catalog.${type}${touch}
 WHERE ${q(key.name)}=$2::pg_catalog.${key.type} AND xmin=$3::pg_catalog.xid AND ctid=$4::pg_catalog.tid
 AND (${column} IS NULL OR octet_length(${column}::pg_catalog.text)<=${DATABASE_EDIT_VALUE_BYTES}) RETURNING 1 AS updated`,[request.value,row.keyValue,row.version,row.tuple]);
 need(result.rows.length<=1&&result.rows.every(r=>r.updated===1));return result.rows.length===1;
}
