import type {AdminSession} from "@zoeskoul/db";
import type {DatabaseMutationOutcome,ProductionTransactionProof} from "./projectDatabaseRecordEdit";
const epoch=/^[0-9]{1,18}(\.[0-9]{1,6})?$/;
const xid=/^[1-9][0-9]{0,19}$/;
const backendStart=`(SELECT extract(epoch FROM backend_start)::text FROM pg_catalog.pg_stat_activity WHERE pid=pg_catalog.pg_backend_pid())`;
const postmaster=`extract(epoch FROM pg_catalog.pg_postmaster_start_time())::text`;
export function validProductionTransactionProof(v:unknown):v is ProductionTransactionProof{
 if(!v||typeof v!=="object")return false;
 const p=v as Partial<ProductionTransactionProof>;
 return Object.keys(v).length===4&&typeof p.xid==="string"&&xid.test(p.xid)&&BigInt(p.xid)<=18446744073709551615n&&typeof p.pid==="number"&&Number.isSafeInteger(p.pid)&&p.pid>0&&p.pid<=2147483647&&typeof p.started==="string"&&epoch.test(p.started)&&typeof p.postmaster==="string"&&epoch.test(p.postmaster);
}
export async function captureProductionTransactionProof(session:AdminSession):Promise<ProductionTransactionProof>{
 const {rows}=await session.query(`SELECT pg_catalog.pg_current_xact_id()::text AS xid,pg_catalog.pg_backend_pid() AS pid,${backendStart} AS started,${postmaster} AS postmaster WHERE NOT pg_catalog.pg_is_in_recovery()`);
 if(rows.length!==1||!validProductionTransactionProof(rows[0]))throw Error("DATABASE_BROWSER_UNAVAILABLE");
 return rows[0];
}
/** Deliberately NOT recovery across restart, failover, restore or XID history
 * expiry. The caller must authenticate the same committed allocation/cluster.
 * The old backend must be gone, so original outcome settlement cannot race
 * the recovery read while the original transaction is still executing. */
export async function observeCrossSessionProductionTransaction(session:AdminSession,identity:{database:string;runtimeRole:string},proof:ProductionTransactionProof):Promise<DatabaseMutationOutcome|null>{
 if(!validProductionTransactionProof(proof))return null;
 try{
  const {rows}=await session.query(`SELECT CASE WHEN pg_catalog.current_database()=$1 AND current_user=$2 AND session_user=$2 AND ${postmaster}=$3 AND NOT pg_catalog.pg_is_in_recovery() AND pg_catalog.pg_backend_pid()<>$4::pg_catalog.int4 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_stat_activity WHERE pid=$4::pg_catalog.int4 AND (backend_start IS NULL OR extract(epoch FROM backend_start)::text=$5)) THEN pg_catalog.pg_xact_status($6::pg_catalog.xid8) END AS status`,[identity.database,identity.runtimeRole,proof.postmaster,proof.pid,proof.started,proof.xid]);
  return rows.length===1?(rows[0]?.status==="committed"?"committed":rows[0]?.status==="aborted"?"rolled_back":null):null;
 }catch{return null;}
}

// A postmaster can internally restart backends after a crash. Require the
// exact checkpoint as well, observed through the existing privileged cluster
// authority. A normal checkpoint change is also deliberately fail-closed.
export function validProductionRecoveryCheckpoint(v:unknown):v is string{
 return typeof v==="string"&&/^[1-9][0-9]{0,9}:[0-9A-F]{1,8}\/[0-9A-F]{1,8}:[0-9]{1,18}(\.[0-9]{1,6})?$/.test(v);
}
export async function readProductionRecoveryCheckpoint(session:AdminSession,clusterSystemId:string):Promise<string|null>{
 try{
  const {rows}=await session.query(`SELECT c.timeline_id::text AS timeline,c.checkpoint_lsn::text AS checkpoint,${postmaster} AS postmaster FROM pg_catalog.pg_control_checkpoint() c CROSS JOIN pg_catalog.pg_control_system() s WHERE s.system_identifier::text=$1 AND pg_catalog.current_database()='postgres' AND current_user=session_user AND (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname=current_user) AND NOT pg_catalog.pg_is_in_recovery()`,[clusterSystemId]);
  if(rows.length!==1)return null;
  const r=rows[0];if(typeof r?.timeline!=="string"||typeof r.checkpoint!=="string"||typeof r.postmaster!=="string")return null;
  const value=`${r.timeline}:${r.checkpoint}:${r.postmaster}`;
  return validProductionRecoveryCheckpoint(value)?value:null;
 }catch{return null;}
}

/** Privileged metadata-only observer for the exact allocation after unpublish.
 * The runtime role may be suspended. Never query a customer table, assume
 * the old session is gone, or accept a changed checkpoint or cluster. */
export async function observeDetachedProductionTransaction(session:AdminSession,identity:{database:string;clusterSystemId:string},proof:ProductionTransactionProof,checkpoint:string):Promise<DatabaseMutationOutcome|null>{
 if(!validProductionTransactionProof(proof)||!validProductionRecoveryCheckpoint(checkpoint)||!checkpoint.endsWith(":"+proof.postmaster))return null;
 try{
  const {rows}=await session.query(`SELECT CASE WHEN pg_catalog.current_database()=$1 AND sys.system_identifier::text=$2 AND current_user=session_user AND (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname=current_user) AND NOT pg_catalog.pg_is_in_recovery() AND ${postmaster}=$3 AND (c.timeline_id::text||':'||c.checkpoint_lsn::text||':'||${postmaster})=$4 AND pg_catalog.pg_backend_pid()<>$5::pg_catalog.int4 AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_stat_activity WHERE pid=$5::pg_catalog.int4 AND (backend_start IS NULL OR extract(epoch FROM backend_start)::text=$6)) THEN pg_catalog.pg_xact_status($7::pg_catalog.xid8) END AS status FROM pg_catalog.pg_control_checkpoint() c CROSS JOIN pg_catalog.pg_control_system() sys`,[identity.database,identity.clusterSystemId,proof.postmaster,checkpoint,proof.pid,proof.started,proof.xid]);
  return rows.length===1?(rows[0]?.status==="committed"?"committed":rows[0]?.status==="aborted"?"rolled_back":null):null;
 }catch{return null;}
}
