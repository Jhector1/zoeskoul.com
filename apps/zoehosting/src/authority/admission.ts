import {randomUUID} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";

type Database = Pick<PrismaClient,"$queryRaw">;
export type HostingLane = "embedded-web"|"embedded-worker"|"private-api"|"private-worker";

// Readiness is advisory only. Actual admission is serialized in PostgreSQL.
export async function hostingAuthorityReady(db:Database,lane:HostingLane){
 const rows=await db.$queryRaw<Array<{ok:boolean}>>`SELECT public.hosting_authority_ready(${lane}::text) AS ok`;
 return rows.length===1&&rows[0].ok===true;
}

// The ticket commits before calling work. Do not hold a Prisma transaction
// across an external request, and never retry an uncertain ticket insertion.
// Durable business journals remain responsible for uncertain remote outcomes.
export async function withHostingAdmission<T>(db:Database,lane:HostingLane,work:()=>Promise<T>):Promise<T>{
 const ticket=randomUUID();
 const rows=await db.$queryRaw<Array<{ok:boolean}>>`SELECT public.hosting_authority_admit(${lane}::text,${ticket}::uuid) AS ok`;
 if(rows.length!==1||rows[0].ok!==true)throw Error("HOSTING_AUTHORITY_CLOSED");
 try{return await work()}
 finally{
  const released=await db.$queryRaw<Array<{ok:boolean}>>`SELECT public.hosting_authority_leave(${lane}::text,${ticket}::uuid) AS ok`;
  if(released.length!==1||released[0].ok!==true)throw Error("HOSTING_AUTHORITY_RELEASE_UNCONFIRMED");
 }
}
