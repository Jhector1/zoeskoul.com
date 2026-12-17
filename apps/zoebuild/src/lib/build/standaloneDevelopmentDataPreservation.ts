import "server-only";
import {createHmac,timingSafeEqual} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {deriveAppDatabaseNames,type AdminSession} from "@zoeskoul/db";
import type {StandaloneDatabaseAdminConfiguration,VerificationDatabaseScope} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {matchesMigrationHistory,parseExpectedMigrationHistory,readStandaloneMigrationHistoryRows,type ExpectedMigration} from "./standaloneVerificationMigrationJournal";

const SHA=/^[a-f0-9]{64}$/;
const denied=()=>Error("APP_DATABASE_EXISTING_DATA_PRESERVATION_REQUIRED");
function need(ok:unknown):asserts ok{if(!ok)throw denied();}
function ident(value:string){need(value.length>0&&!value.includes("\0"));return '"'+value.replaceAll('"','""')+'"';}
const ordered=(a:string,b:string)=>a<b?-1:a>b?1:0;
type Column=Readonly<{name:string;type:string;collation:string|null}>;
type Table=Readonly<{name:string;columns:readonly Column[];count:string;digest:string}>;
type Sequence=Readonly<{name:string;lastValue:string;isCalled:boolean}>;
type Projection=Readonly<{name:string;columns:readonly Column[]}>;
export type ExistingDataEvidence=Readonly<{
 context:VerificationDatabaseScope;clusterSystemId:string;sourceAllocationId:string;baselineHistory:readonly ExpectedMigration[];tables:readonly Table[];sequences:readonly Sequence[];seal:string;
}>;
export type ExistingDataObservation=Readonly<{
 scope:VerificationDatabaseScope;admin:StandaloneDatabaseAdminConfiguration;
 environment:"development"|"verification";allocationId:string;database:string;
 history:readonly ExpectedMigration[];evidenceKey:string;
 /** Trusted caller must validate the exact owner, revision, attempt, snapshot,
  * allocation and continuous exclusion fence. This is NOT a lease. */
 authorize:()=>Promise<boolean>;
}>;
async function check(authorize:()=>Promise<boolean>){need(await authorize()===true);}
// JSONB does not preserve object member insertion order. Canonicalize evidence
// before HMACs so durable readback has the same digest as in-memory evidence.
function canonicalJson(value:unknown):string{
 if(Array.isArray(value))return "["+value.map(canonicalJson).join(",")+"]";
 if(value!==null&&typeof value==="object")return "{"+Object.keys(value).sort().map(k=>JSON.stringify(k)+":"+canonicalJson((value as Record<string,unknown>)[k])).join(",")+"}";
 return JSON.stringify(value);
}
function sealEvidence(e:Omit<ExistingDataEvidence,"seal">,key:string){
 return createHmac("sha256",Buffer.from(key,"hex")).update(canonicalJson(["zoebuild-existing-data-evidence-v1",e.context,e.clusterSystemId,e.sourceAllocationId,e.baselineHistory,e.tables,e.sequences])).digest("hex");
}

export function existingDataEvidenceSealMatches(value:unknown,key:string):value is ExistingDataEvidence{
 try{
  if(!value||typeof value!=="object"||Array.isArray(value)||!SHA.test(key))return false;
  const e=value as ExistingDataEvidence;
  return typeof e.seal==="string"&&SHA.test(e.seal)&&timingSafeEqual(Buffer.from(e.seal,"hex"),Buffer.from(sealEvidence(e,key),"hex"));
 }catch{return false;}
}

/** Only ordinary, migration-role-owned public tables are supported by this
 * strict additive preservation policy. Fail closed on unsupported storage,
 * inherited/partitioned tables, materialized/foreign tables and RLS rather
 * than emit misleading partial evidence. No user data is sent to a model. */
async function inventory(session:AdminSession,role:string){
 const schemas=await session.query("SELECT NOT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname<>'public' AND nspname<>'information_schema' AND nspname !~ '^pg_') AS supported");
 need(schemas.rows.length===1&&schemas.rows[0]?.supported===true);
 const relations=await session.query(`SELECT c.relname AS name,c.relkind AS kind,pg_get_userbyid(c.relowner)=$1 AS owned,
  c.relrowsecurity OR c.relforcerowsecurity AS rls,
  c.relispartition OR EXISTS(SELECT 1 FROM pg_inherits i WHERE i.inhrelid=c.oid OR i.inhparent=c.oid) AS inherited,
  c.relpersistence AS persistence FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind IN ('r','p','f','m','S') AND c.relname<>'_prisma_migrations'`,[role]);
 const columns=await session.query(`SELECT c.relname AS "table",a.attname AS name,format_type(a.atttypid,a.atttypmod) AS type,
  CASE WHEN a.attcollation=0 THEN NULL ELSE (SELECT quote_ident(nc.nspname)||'.'||quote_ident(co.collname) FROM pg_collation co JOIN pg_namespace nc ON nc.oid=co.collnamespace WHERE co.oid=a.attcollation) END AS collation
  FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='public' AND c.relkind='r' AND c.relname<>'_prisma_migrations' AND a.attnum>0 AND NOT a.attisdropped`);
 const tables:Projection[]=[],sequences:string[]=[],seen=new Set<string>();
 for(const row of relations.rows){
  need(typeof row.name==="string"&&!seen.has(row.name)&&row.owned===true&&row.rls===false&&row.inherited===false&&row.persistence==="p"&&(row.kind==="r"||row.kind==="S"));
  seen.add(row.name);ident(row.name);
  if(row.kind==="S"){sequences.push(row.name);continue;}
  const projected:Column[]=[],names=new Set<string>();
  for(const col of columns.rows.filter(c=>c.table===row.name)){
   need(typeof col.name==="string"&&!names.has(col.name)&&typeof col.type==="string"&&col.type.length>0&&(col.collation===null||typeof col.collation==="string"));
   ident(col.name);names.add(col.name);projected.push({name:col.name,type:col.type,collation:col.collation});
  }
  need(projected.length>0);tables.push({name:row.name,columns:projected.sort((a,b)=>ordered(a.name,b.name))});
 }
 return {tables:tables.sort((a,b)=>ordered(a.name,b.name)),sequences:sequences.sort(ordered)};
}

/** Hash a multiset of exact old-column JSON rows in deterministic order.
 * A fixed-size cursor bounds transport per fetch; it is not a table size or
 * row count quota. SQL only returns row hashes, never raw business records.
 * Row-to-JSON serialization deliberately avoids JS numeric conversion. */
async function fingerprint(session:AdminSession,table:Projection,key:string,context:VerificationDatabaseScope,authorize:()=>Promise<boolean>):Promise<Table>{
 const h=createHmac("sha256",Buffer.from(key,"hex")).update(canonicalJson(["zoebuild-existing-data-v1",context,table.name,table.columns])+"\0");
 const cols=table.columns.map(c=>ident(c.name)).join(",");
 await check(authorize);
 await session.query(`DECLARE zb_data_preservation NO SCROLL CURSOR FOR SELECT digest FROM (
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.row_to_json(projected)::text,'UTF8')),'hex') AS digest
  FROM (SELECT ${cols} FROM ONLY public.${ident(table.name)}) AS projected
 ) AS hashed ORDER BY digest COLLATE pg_catalog."C"`);
 let count=0n;
 try{
  for(;;){
   await check(authorize);
   const batch=await session.query("FETCH FORWARD 256 FROM zb_data_preservation");
   need(batch.rows.length<=256);
   for(const row of batch.rows){need(typeof row.digest==="string"&&SHA.test(row.digest));h.update(row.digest);count++;}
   if(batch.rows.length<256)break;
  }
 }finally{await session.query("CLOSE zb_data_preservation");}
 return {...table,count:count.toString(),digest:h.update("\0"+count.toString()).digest("hex")};
}

/** Internal read-only observation. With baseline, verify all original rows,
 * columns and sequences while permitting additional columns/tables. Capture
 * and comparison must be orchestrated under a continuous writer-exclusion
 * fence; this function alone cannot authorize copying, DDL or promotion.
 * Evidence is server-private, not a signed or durable migration receipt. */
export async function observeExistingDevelopmentData(input:ExistingDataObservation,baseline?:ExistingDataEvidence):Promise<ExistingDataEvidence>{
 const {scope:rawScope,admin,environment,allocationId,database,evidenceKey,authorize}=input;
 const context:VerificationDatabaseScope={ownerId:rawScope.ownerId,projectId:rawScope.projectId,sourceVersion:rawScope.sourceVersion,attemptId:rawScope.attemptId,snapshotSha256:rawScope.snapshotSha256};
 const before=baseline?structuredClone(baseline):undefined;
 const fence=admin.fence;
 const names=deriveAppDatabaseNames(context.projectId,environment,allocationId);
 const history=parseExpectedMigrationHistory(input.history);
 need((environment==="development"||environment==="verification")&&names.database===database&&history&&SHA.test(evidenceKey)&&typeof context.ownerId==="string"&&context.ownerId.length>0&&Number.isSafeInteger(context.sourceVersion)&&context.sourceVersion>0&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(context.attemptId)&&SHA.test(context.snapshotSha256)&&/^\d{1,20}$/.test(fence.applicationSystemId)&&/^\d{1,20}$/.test(fence.platformSystemId)&&fence.applicationSystemId!==fence.platformSystemId&&fence.maintenanceDatabase==="postgres");
 if(before)need(isDeepStrictEqual(before.context,context)&&before.clusterSystemId===fence.applicationSystemId&&/^[a-f0-9]{32}$/.test(before.sourceAllocationId)&&(environment!=="development"||allocationId===before.sourceAllocationId)&&isDeepStrictEqual(before.baselineHistory,history.slice(0,before.baselineHistory.length))&&existingDataEvidenceSealMatches(before,evidenceKey));
 // An isolated candidate cannot serve as the original baseline.
 else need(environment==="development");
 await check(authorize);
 const result=await admin.connect(database,async session=>{
  const identity=await session.query("SELECT current_database() AS db, system_identifier::text AS sid, NOT pg_is_in_recovery() AS writable, current_user=session_user AS direct, (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS admin FROM pg_control_system()");
  const row=identity.rows[0];need(identity.rows.length===1&&row?.db===database&&row.sid===fence.applicationSystemId&&row.writable===true&&row.direct===true&&row.admin===true);
  const idle=async()=>{const active=await session.query("SELECT count(*)::text AS active FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()",[database]);need(active.rows.length===1&&active.rows[0]?.active==="0");};
  await idle();
  await session.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try{return await observeExistingDataInTransaction(session,input,before);}
  finally{await session.query("ROLLBACK");await idle();}
 });
 await check(authorize);
 return result;
}
/** Trusted internal observation inside an already open transaction. The caller must
 * first validate cluster identity, exclude external writers and own the transaction.
 * It does not begin/commit/rollback or grant any database privileges. */
export async function observeExistingDataInTransaction(session:AdminSession,input:ExistingDataObservation,baseline?:ExistingDataEvidence):Promise<ExistingDataEvidence>{
 const {scope:rawScope,admin,environment,allocationId,database,evidenceKey,authorize}=input;
 const context:VerificationDatabaseScope={ownerId:rawScope.ownerId,projectId:rawScope.projectId,sourceVersion:rawScope.sourceVersion,attemptId:rawScope.attemptId,snapshotSha256:rawScope.snapshotSha256};
 const before=baseline?structuredClone(baseline):undefined;
 const fence=admin.fence;
 const names=deriveAppDatabaseNames(context.projectId,environment,allocationId);
 const history=parseExpectedMigrationHistory(input.history);
 need((environment==="development"||environment==="verification")&&names.database===database&&history&&SHA.test(evidenceKey)&&typeof context.ownerId==="string"&&context.ownerId.length>0&&Number.isSafeInteger(context.sourceVersion)&&context.sourceVersion>0&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(context.attemptId)&&SHA.test(context.snapshotSha256)&&/^\d{1,20}$/.test(fence.applicationSystemId)&&/^\d{1,20}$/.test(fence.platformSystemId)&&fence.applicationSystemId!==fence.platformSystemId&&fence.maintenanceDatabase==="postgres");
 if(before)need(isDeepStrictEqual(before.context,context)&&before.clusterSystemId===fence.applicationSystemId&&/^[a-f0-9]{32}$/.test(before.sourceAllocationId)&&(environment!=="development"||allocationId===before.sourceAllocationId)&&isDeepStrictEqual(before.baselineHistory,history.slice(0,before.baselineHistory.length))&&existingDataEvidenceSealMatches(before,evidenceKey));
 // An isolated candidate cannot serve as the original baseline.
 else need(environment==="development");
 try {
   await session.query("SET LOCAL search_path=pg_catalog");
   await session.query("SET LOCAL statement_timeout='15s'");
   await session.query("SET LOCAL lock_timeout='5s'");
   await session.query("SET LOCAL TimeZone='UTC'");
   await session.query("SET LOCAL DateStyle='ISO, YMD'");
   await session.query("SET LOCAL IntervalStyle='iso_8601'");
   await session.query("SET LOCAL extra_float_digits=3");
   await session.query("SET LOCAL bytea_output='hex'");
   const largeObjects=await session.query("SELECT NOT EXISTS(SELECT 1 FROM pg_largeobject_metadata) AS supported");
   need(largeObjects.rows.length===1&&largeObjects.rows[0]?.supported===true);
   await session.query(`SET LOCAL ROLE ${ident(names.migrationRole)}`);
   await session.query("SET LOCAL row_security=off");
   need(matchesMigrationHistory(history,await readStandaloneMigrationHistoryRows(session)));
   const catalog=await inventory(session,names.migrationRole);
   const selected:Projection[]=before?before.tables.map(old=>{
    const current=catalog.tables.find(t=>t.name===old.name);need(current);
    for(const col of old.columns)need(current.columns.some(c=>isDeepStrictEqual(c,col)));
    return {name:old.name,columns:old.columns};
   }):catalog.tables;
   const tables:Table[]=[],sequences:Sequence[]=[];
   for(const table of selected)tables.push(await fingerprint(session,table,evidenceKey,context,authorize));
   for(const name of before?before.sequences.map(s=>s.name):catalog.sequences){
    await check(authorize);need(catalog.sequences.includes(name));
    const values=await session.query(`SELECT last_value::text AS "lastValue",is_called AS "isCalled" FROM public.${ident(name)}`);
    const v=values.rows[0];need(values.rows.length===1&&typeof v?.lastValue==="string"&&/^-?\d+$/.test(v.lastValue)&&typeof v.isCalled==="boolean");
    sequences.push({name,lastValue:v.lastValue,isCalled:v.isCalled});
   }
   if(before)need(isDeepStrictEqual(before.tables,tables)&&isDeepStrictEqual(before.sequences,sequences));
   await check(authorize);
   const evidence={context,clusterSystemId:fence.applicationSystemId,sourceAllocationId:before?.sourceAllocationId??allocationId,baselineHistory:before?.baselineHistory??history,tables,sequences};
   return {...evidence,seal:sealEvidence(evidence,evidenceKey)};
 }finally{await session.query("RESET ROLE");}
}
