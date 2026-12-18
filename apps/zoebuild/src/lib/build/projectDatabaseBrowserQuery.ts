import type {AdminSession} from "@zoeskoul/db";
import {DATABASE_PAGE_SIZE,DATABASE_EDIT_VALUE_BYTES,validDatabaseIdentifier,parseDatabaseRowQuery,parseDatabaseRecordTarget,type DatabaseBrowseRequest,type DatabaseBrowseResult,type DatabaseRecordUpdate,type DatabaseRecordUpdateResult,type DatabaseRecordMutation,type DatabaseRecordMutationResult} from "./projectDatabaseBrowserContract";
import {databaseEditMetadata,sealDatabaseRow,updateDatabaseCell,quoteDatabaseIdentifier as q,requireDatabaseBrowser as need,type DatabaseEditContext,type DatabaseMutationOutcome} from "./projectDatabaseRecordEdit";
import {databaseReferenceChoices} from "./projectDatabaseReferenceChoices";
import {captureProductionTransactionProof} from "./projectProductionTransactionProof";
import {canDeleteDatabaseRow,databaseInsertPage,deleteDatabaseRow,insertDatabaseRow} from "./projectDatabaseRecordCrud";
// Fixed built-in types only. Never invoke generated type output functions,
// views, foreign tables, virtual generated columns or arbitrary SQL.
const SAFE_TYPES=new Set([16,20,21,23,25,26,114,700,701,1042,1043,1082,1083,1114,1184,1186,1266,1700,2950,3802]);
const NUMERIC_COMPARISON_TYPES=new Set([20,21,23,1700]);
const TEXT_TYPES=new Set([25,1042,1043]);
const SORT_TYPES=new Set([16,20,21,23,25,26,700,701,1042,1043,1082,1083,1114,1184,1186,1266,1700,2950]);
const catalog=`SELECT c.oid::text AS oid,c.relname AS name,
 (c.relkind='r' AND c.relam=(SELECT oid FROM pg_am WHERE amname='heap') AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity AND has_table_privilege(c.oid,'SELECT')) AS readable
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relkind IN ('r','p') AND pg_get_userbyid(c.relowner)=$1 AND c.relname !~* '^(_prisma_|__drizzle)'`;
/** Run under the allocation's actual runtime login, never the admin login.
 * Each request uses a short read-only transaction; pages are not a cross-request
 * consistent snapshot. Ordinary heap tables only, no inherited children. */
type Identity={database:string;runtimeRole:string;migrationRole:string};
async function lockTable(session:AdminSession,identity:Identity,tableName:string,write=false){
 need(validDatabaseIdentifier(tableName));
 const table=await session.query(catalog+" AND c.relname=$2",[identity.migrationRole,tableName]);
 need(table.rows.length===1&&table.rows[0]?.readable===true&&typeof table.rows[0]?.oid==="string"&&/^\d+$/.test(table.rows[0].oid));
 const name=`public.${q(tableName)}`,oid=table.rows[0]!.oid as string;
 await session.query(`LOCK TABLE ONLY ${name} IN ${write?"ROW EXCLUSIVE":"ACCESS SHARE"} MODE`);
 const verified=await session.query(catalog+" AND c.relname=$2",[identity.migrationRole,tableName]);
 need(verified.rows.length===1&&verified.rows[0]?.oid===oid&&verified.rows[0]?.readable===true);
 return {oid,name};
}
export async function browseProjectDatabase(session:AdminSession,identity:Identity,request:DatabaseBrowseRequest,editing?:DatabaseEditContext):Promise<DatabaseBrowseResult>{
 await session.query("BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY");
 try {
  await session.query("SET LOCAL search_path=pg_catalog");
  await session.query("SET LOCAL statement_timeout='4000ms'");
  await session.query("SET LOCAL lock_timeout='1000ms'");
  const id=await session.query("SELECT current_database()=$1 AND current_user=$2 AND session_user=$2 AND current_setting('transaction_read_only')='on' AS ok",[identity.database,identity.runtimeRole]);
  need(id.rows.length===1&&id.rows[0]?.ok===true);
  if(request.action==="tables"){
   const {rows}=await session.query(catalog+" ORDER BY c.relname LIMIT 201",[identity.migrationRole]);
   need(rows.length<=201);
   return {kind:"tables",tables:rows.slice(0,200).filter(r=>validDatabaseIdentifier(r.name)).map(r=>({name:r.name as string,readable:r.readable===true})),truncated:rows.length>200};
  }
  need(validDatabaseIdentifier(request.table)&&Number.isSafeInteger(request.offset)&&request.offset>=0&&request.offset<=10000&&request.offset%DATABASE_PAGE_SIZE===0);
  // Resolve and lock the exact relation, then re-read the catalog under
  // READ COMMITTED before touching records. Never accept a schema name.
  const {oid,name}=await lockTable(session,identity,request.table);
  const metadata=await session.query(`SELECT a.attname AS name,a.atttypid::integer AS type_id,t.typname AS type,a.attgenerated::text AS generated
    FROM pg_attribute a JOIN pg_type t ON t.oid=a.atttypid WHERE a.attrelid=$1::oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum LIMIT 25`,[oid]);
  need(metadata.rows.length>0&&metadata.rows.length<=25);
  const columns=metadata.rows.slice(0,24).map(c=>{
   need(validDatabaseIdentifier(c.name)&&typeof c.type==="string"&&typeof c.type_id==="number");
   return {name:c.name as string,type:c.type as string,preview:SAFE_TYPES.has(c.type_id as number)&&c.generated!=="v"};
  });
  if(request.referenceColumn!==undefined){
   need(editing&&columns.some(c=>c.name===request.referenceColumn&&c.preview));
   const referenceChoices=await databaseReferenceChoices(session,{oid,column:request.referenceColumn,migrationRole:identity.migrationRole,offset:request.offset,...(request.referenceSearch?{search:request.referenceSearch}:{}),...(request.referenceValue?{selected:request.referenceValue}:{})},table=>lockTable(session,identity,table));
   return {kind:"rows",table:request.table,columns,rows:[],offset:request.offset,more:false,columnsTruncated:metadata.rows.length>24,...(referenceChoices?{referenceChoices}:{})};
  }
  // Schema inspection is a catalog-only operation: never fetch record values,
  // tuple references or insertion tokens for model context.
  if(request.schemaOnly===true){need(request.offset===0&&request.query===undefined);return {kind:"rows",table:request.table,columns,rows:[],offset:0,more:false,columnsTruncated:metadata.rows.length>24};}
  // Internal exact-command preparation returns only the catalog and a signed
  // insertion reference. It never reads or serializes existing record values.
  if(request.prepareInsert===true){
   need(request.offset===0&&request.query===undefined&&request.schemaOnly===undefined&&editing&&(!editing.production||editing.claimInsert));
   const inserting=await databaseInsertPage(session,oid,request.table,editing!);
   return {kind:"rows",table:request.table,columns,rows:[],offset:0,more:false,columnsTruncated:metadata.rows.length>24,...(inserting?{inserting}:{})};
  }
  // Internal exact-key preparation: validate the actual single-column PK,
  // then select only its tuple identity, never the existing record contents.
  if(request.prepareTarget!==undefined){
   need(request.offset===0&&request.query===undefined&&request.schemaOnly===undefined&&request.prepareInsert===undefined&&editing);
   const target=parseDatabaseRecordTarget(request.prepareTarget),edit=await databaseEditMetadata(session,oid);
   need(target&&edit&&target.keyColumn===edit.key.name);
   const key=q(edit!.key.name);
   const match=await session.query(`SELECT ${key}::pg_catalog.text AS row_key,xmin::text AS row_version,ctid::text AS row_tuple FROM ONLY ${name} WHERE ${key}=$1::pg_catalog.${edit!.key.type} AND (${key}::pg_catalog.text COLLATE pg_catalog."C")=$2::pg_catalog.text LIMIT 2`,[target!.keyValue,target!.keyValue]);
   need(match.rows.length<=1);
   const row=match.rows[0];
   const token=row&&row.row_key===target!.keyValue&&typeof row.row_version==="string"&&typeof row.row_tuple==="string"?sealDatabaseRow(editing!,{oid,table:request.table,keyColumn:edit!.key.name,keyValue:target!.keyValue,version:row.row_version,tuple:row.row_tuple,schema:edit!.schema}):null;
   return {kind:"rows",table:request.table,columns,rows:[],offset:0,more:false,columnsTruncated:metadata.rows.length>24,...(token?{target:{token}}:{})};
  }
  // Positional array output avoids collisions with property names and never
  // serializes an entire row, unbounded field, unsupported type or binary blob.
  const fields=columns.map(c=>c.preview?`left(${q(c.name)}::pg_catalog.text,512)`:`NULL::pg_catalog.text`);
  const edit=editing?await databaseEditMetadata(session,oid):null;
  const editable=edit?columns.flatMap((c,i)=>c.preview&&edit.columns.has(c.name)?[i]:[]):[];
  const extras=edit&&editable.length?`,CASE WHEN octet_length(${q(edit.key.name)}::pg_catalog.text)<=128 THEN ${q(edit.key.name)}::pg_catalog.text END AS row_key,xmin::text AS row_version,ctid::text AS row_tuple,ARRAY[${columns.map((c,i)=>editable.includes(i)?`(${q(c.name)} IS NULL OR octet_length(${q(c.name)}::pg_catalog.text)<=${DATABASE_EDIT_VALUE_BYTES})`:"false").join(",")}] AS complete`:"";
  // Query expressions are compiled exclusively from verified catalog columns.
  // Literal search is case-insensitive, not a LIKE pattern or arbitrary SQL.
  const query=request.query===undefined?undefined:parseDatabaseRowQuery(request.query);need(query!==null);
  const params:unknown[]=[DATABASE_PAGE_SIZE+1,request.offset],where:string[]=[];
  const bind=(value:string)=>{params.push(value);return `$${params.length}::pg_catalog.text`;};
  const column=(name:string)=>{const i=columns.findIndex(c=>c.name===name&&c.preview);need(i>=0);return {sql:q(columns[i]!.name),type:metadata.rows[i]!.type_id as number};};
  const text=(sql:string)=>`(${sql}::pg_catalog.text COLLATE pg_catalog."C")`;
  const contains=(sql:string,parameter:string)=>`pg_catalog.strpos(pg_catalog.lower(${text(sql)}),pg_catalog.lower(${parameter} COLLATE pg_catalog."C"))>0`;
  if(query?.search){const candidates=columns.filter((c,i)=>c.preview&&TEXT_TYPES.has(metadata.rows[i]!.type_id as number));if(candidates.length){const term=bind(query.search);where.push(`(${candidates.map(c=>contains(q(c.name),term)).join(" OR ")})`);}else where.push("false");}
  if(query?.filter){const f=query.filter,c=column(f.column);if(f.operator==="is-null"||f.operator==="not-null")where.push(`${c.sql} IS ${f.operator==="not-null"?"NOT ":""}NULL`);else if("value" in f){const term=bind(f.value);if(f.operator==="contains"){need(TEXT_TYPES.has(c.type));where.push(contains(c.sql,term));}else if(f.operator==="equals")where.push(`${text(c.sql)}=${term}`);else{need(NUMERIC_COMPARISON_TYPES.has(c.type));const op={lt:"<",lte:"<=",gt:">",gte:">="}[f.operator];where.push(`(${c.sql}::pg_catalog.numeric) ${op} (${term}::pg_catalog.numeric)`);}}}
  let order="ctid";if(query?.sort){const c=column(query.sort.column);need(SORT_TYPES.has(c.type));order=`${c.sql}${TEXT_TYPES.has(c.type)?' COLLATE pg_catalog."C"':""} ${query.sort.direction==="desc"?"DESC":"ASC"} NULLS LAST, ctid`;}
  const data=await session.query(`SELECT ARRAY[${fields.join(",")}] AS cells${extras} FROM ONLY ${name}${where.length?` WHERE ${where.join(" AND ")}`:""} ORDER BY ${order} LIMIT $1 OFFSET $2`,params);
  need(data.rows.length<=DATABASE_PAGE_SIZE+1&&data.rows.every(r=>Array.isArray(r.cells)&&r.cells.length===columns.length&&r.cells.every(v=>v===null||typeof v==="string"&&v.length<=1024)));
  const page=data.rows.slice(0,DATABASE_PAGE_SIZE);
  const deletable=editing&&edit&&editable.length?await canDeleteDatabaseRow(session,oid):false;
  const inserting=editing&&(!editing.production||editing.claimInsert)?await databaseInsertPage(session,oid,request.table,editing):undefined;
  const editPage=editing&&edit&&editable.length?{columns:editable,tokens:page.map(r=>typeof r.row_key==="string"&&typeof r.row_version==="string"&&typeof r.row_tuple==="string"?sealDatabaseRow(editing,{oid,table:request.table,keyColumn:edit.key.name,keyValue:r.row_key,version:r.row_version,tuple:r.row_tuple,schema:edit.schema}):null),complete:page.map(r=>columns.map((_,i)=>Array.isArray(r.complete)&&r.complete[i]===true)),...(deletable?{deletable:true}:{}),...(edit.automaticUpdatedAt?{automaticUpdatedAt:edit.automaticUpdatedAt}:{}),...(edit.referenceColumns?{referenceColumns:edit.referenceColumns}:{})}:undefined;
  return {kind:"rows",table:request.table,columns,rows:page.map(r=>r.cells as (string|null)[]),offset:request.offset,more:data.rows.length>DATABASE_PAGE_SIZE&&request.offset<10000,columnsTruncated:metadata.rows.length>24,...(editPage?{editing:editPage}:{}),...(inserting?{inserting}:{})};
 } finally {await session.query("ROLLBACK");}
}

// A full transaction ID and backend lifetime are useful only on the original
// non-pooled TLS session. Never use a fresh connection, a timeout, or row
// contents as proof of the outcome. The server-side adapter never reconnects.
type SameSessionTransaction={xid:string;pid:number;started:string};
const backendStart=`(SELECT extract(epoch FROM backend_start)::text FROM pg_catalog.pg_stat_activity WHERE pid=pg_catalog.pg_backend_pid())`;
async function captureSameSessionTransaction(session:AdminSession):Promise<SameSessionTransaction>{
 const {rows}=await session.query(`SELECT pg_catalog.pg_current_xact_id()::text AS xid,pg_catalog.pg_backend_pid() AS pid,${backendStart} AS started WHERE NOT pg_catalog.pg_is_in_recovery()`);
 const row=rows[0];
 if(rows.length!==1||typeof row?.xid!=="string"||! /^[1-9][0-9]{0,19}$/.test(row.xid)||typeof row.pid!=="number"||!Number.isSafeInteger(row.pid)||row.pid<=0||typeof row.started!=="string"||! /^[0-9]{1,18}(\.[0-9]{1,6})?$/.test(row.started))throw Error("DATABASE_BROWSER_UNAVAILABLE");
 return {xid:row.xid,pid:row.pid,started:row.started};
}
async function observeSameSessionTransaction(session:AdminSession,proof:SameSessionTransaction):Promise<DatabaseMutationOutcome|null>{
 try{
  const {rows}=await session.query(`SELECT CASE WHEN pg_catalog.pg_backend_pid()=$2::pg_catalog.int4 AND ${backendStart}=$3::pg_catalog.text AND NOT pg_catalog.pg_is_in_recovery() THEN pg_catalog.pg_xact_status($1::pg_catalog.xid8) END AS status`,[proof.xid,proof.pid,proof.started]);
  if(rows.length!==1)return null;
  return rows[0]?.status==="committed"?"committed":rows[0]?.status==="aborted"?"rolled_back":null;
 }catch{return null;}
}

/** Dedicated write path: the exact allocation is re-authorized before commit. */
export async function updateProjectDatabaseRecord(session:AdminSession,identity:Identity,request:DatabaseRecordUpdate,context:DatabaseEditContext):Promise<DatabaseRecordUpdateResult>{
 const result=await mutateProjectDatabaseRecord(session,identity,request,context);if(result.kind!=="update")throw Error("DATABASE_BROWSER_INVALID");return result;
}
export async function mutateProjectDatabaseRecord(session:AdminSession,identity:Identity,request:DatabaseRecordMutation,context:DatabaseEditContext):Promise<DatabaseRecordMutationResult>{
 const result=(changed:boolean):DatabaseRecordMutationResult=>request.action==="update"?{kind:"update",updated:changed}:request.action==="insert"?{kind:"insert",changed}:{kind:"delete",changed};
 // Production uses the exact database-local migration/runtime-fence lock.
 // Production insertion is only available with a durable claim callback.
 need(!context.production||(request.action==="insert"?context.claimInsert:context.claimRowMutation));
 await session.query("BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE");
 let committed=false,commitAttempted=false;
 let proof:SameSessionTransaction|undefined;
 try{
  await session.query("SET LOCAL search_path=pg_catalog");
  await session.query("SET LOCAL statement_timeout='4000ms'");
  await session.query("SET LOCAL lock_timeout='1000ms'");
  const id=await session.query("SELECT current_database()=$1 AND current_user=$2 AND session_user=$2 AND current_setting('transaction_read_only')='off' AS ok",[identity.database,identity.runtimeRole]);
  need(id.rows.length===1&&id.rows[0]?.ok===true&&await context.authorize());
  if(context.production){
   const lock=await session.query("SELECT pg_try_advisory_xact_lock(99173621,84002) AS locked");
   need(lock.rows.length===1&&lock.rows[0]?.locked===true&&await context.authorize());
  }
  const {oid,name}=await lockTable(session,identity,request.table,true);
  // Capture and bind the original XID to the reservation before customer DML.
  // The wrappers are server-owned; the browser cannot supply transaction evidence.
  const durable=context.production&&context.requireDurableTransactionProof?await captureProductionTransactionProof(session):undefined;
  if(context.production&&context.recoverSameSessionOutcome){need(context.onOutcome);proof=durable??await captureSameSessionTransaction(session);}
  const mutationContext=durable?{...context,
   claimInsert:context.claimInsert? (r:Parameters<NonNullable<DatabaseEditContext["claimInsert"]>>[0])=>context.claimInsert!(r,durable):undefined,
   claimRowMutation:context.claimRowMutation? (r:Parameters<NonNullable<DatabaseEditContext["claimRowMutation"]>>[0])=>context.claimRowMutation!(r,durable):undefined
  }:context;
  if(durable)await session.query("SET LOCAL synchronous_commit=on");
  const changed=request.action==="update"?await updateDatabaseCell(session,oid,name,request,mutationContext):request.action==="insert"?await insertDatabaseRow(session,oid,name,request,mutationContext):await deleteDatabaseRow(session,oid,name,request,mutationContext);
  if(!changed)return result(false);
  need(await context.authorize());
  // Mark the attempt BEFORE sending COMMIT. A later ROLLBACK response cannot
  // establish whether a COMMIT whose response was lost actually succeeded.
  commitAttempted=true;
  await session.query("COMMIT");committed=true;
  if(context.production)await context.onOutcome?.("committed");
  return result(true);
 }finally{
  if(!committed){
   let rollbackFailure:{error:unknown}|undefined;
   try{await session.query("ROLLBACK");}catch(error){rollbackFailure={error};}
   if(context.production&&!commitAttempted&&!rollbackFailure){await context.onOutcome?.("rolled_back");}
   else if(proof){
    // A successful ROLLBACK after a failed COMMIT is not sufficient. A
    // terminal pg_xact_status from the same backend is independent evidence.
    const recovered=await observeSameSessionTransaction(session,proof);
    if(recovered==="rolled_back")await context.onOutcome?.("rolled_back");
    else if(recovered==="committed"&&commitAttempted){
     await context.onOutcome?.("committed");
     // The original COMMIT attempt was the only remaining failure; return
     // success only after evidence and durable receipt settlement agree.
     return result(true);
    }
   }
   if(rollbackFailure)throw rollbackFailure.error;
  }
 }
}
