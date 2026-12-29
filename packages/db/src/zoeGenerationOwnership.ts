import type {Prisma} from "./client.js";
import {Client} from "pg";
import {requireCanonicalDatabaseUrl} from "./databaseUrl.js";

/** Dedicated non-pooled session, not a transaction or an expiring lease.
 * A disconnected owner cannot renew/reconnect this capability. The caller
 * must additionally fence every effect with its exact durable execution ID. */
export type ZoeSessionOwnership=Readonly<{check:()=>Promise<void>;close:()=>Promise<void>}>;
export type ZoeGenerationOwnership=ZoeSessionOwnership&Readonly<{projectId:string}>;
const projectKey=(projectId:string)=>"zoebuild-generation-owner-v1:"+projectId;
/** A manual source mutation holds the same exclusion key until its CAS commits.
 * Never acquire this from the worker which already owns the session lock. */
export async function tryLockZoeGenerationInTransaction(tx:Prisma.TransactionClient,projectId:string){
  const rows=await tx.$queryRaw<{locked:boolean}[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${projectKey(projectId)},0)) AS locked`;
  return rows.length===1&&rows[0]?.locked===true;
}

export async function acquireZoeGenerationOwnership(projectId:string):Promise<ZoeGenerationOwnership|null>{
  if(!/^[A-Za-z0-9_-]{1,48}$/.test(projectId))throw Error("GENERATION_OWNERSHIP_SCOPE_INVALID");
  const ownership=await acquireZoeSessionOwnership(projectKey(projectId));
  return ownership?{projectId,...ownership}:null;
}

/** Independent singleton media lane; never holds a generation project lock. */
export function acquireZoeOriginalMultipartWorkerOwnership():Promise<ZoeSessionOwnership|null>{
  return acquireZoeSessionOwnership("zoebuild-original-multipart-worker-v1");
}

async function acquireZoeSessionOwnership(lockKey:string):Promise<ZoeSessionOwnership|null>{
  const client=new Client({connectionString:requireCanonicalDatabaseUrl(),connectionTimeoutMillis:5000,
    statement_timeout:5000,query_timeout:7500,application_name:"zoebuild-generation-ownership",keepAlive:true});
  let lost=false,closed=false;
  client.on("error",()=>{lost=true;});client.on("end",()=>{lost=true;});
  const close=async()=>{if(closed)return;closed=true;lost=true;await client.end().catch(()=>{});};
  try{
    await client.connect();
    const locked=await client.query<{locked:boolean;pid:number}>("SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked, pg_backend_pid() AS pid",[lockKey]);
    if(locked.rows.length!==1||locked.rows[0]?.locked!==true){await close();return null;}
    const check=async()=>{
      if(lost||closed)throw Error("GENERATION_OWNERSHIP_LOST");
      try{
        // Require the same backend AND the exact granted advisory lock. A
        // session pooler, connection loss or manual backend termination cannot
        // silently turn a new connection into the original owner.
        const current=await client.query<{owned:boolean}>(`SELECT pg_backend_pid()=$2::integer AND EXISTS (
          SELECT 1 FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid() AND granted AND objsubid=1
          AND classid=((hashtextextended($1,0)>>32)&4294967295)::oid AND objid=(hashtextextended($1,0)&4294967295)::oid
        ) AS owned`,[lockKey,locked.rows[0]!.pid]);
        if(lost||closed||current.rows.length!==1||current.rows[0]?.owned!==true)throw Error("GENERATION_OWNERSHIP_LOST");
      }
      catch{await close();throw Error("GENERATION_OWNERSHIP_LOST");}
    };
    await check();
    return {check,close};
  }catch{await close();throw Error("GENERATION_OWNERSHIP_UNAVAILABLE");}
}
/** Reuse the dedicated PostgreSQL ownership primitive in a disjoint namespace. */
export function acquireMailOwnership(tenantId:string,boxId:string) {
  if(!/^[a-zA-Z0-9_:-]{1,128}$/.test(tenantId) || !/^[a-f0-9-]{36}$/.test(boxId)) throw Error("MAIL_SCOPE_INVALID");
  return acquireZoeSessionOwnership("zoemail:v1:"+JSON.stringify([tenantId,boxId]));
}
