import {AsyncLocalStorage} from "node:async_hooks";
import {randomUUID} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";

type Database = Pick<PrismaClient,"$queryRaw">;
export type HostingLane = "embedded-web"|"embedded-worker"|"private-api"|"private-worker";

const admitted=new AsyncLocalStorage<{lane:HostingLane;ticket:string;active:boolean}>();
// The database still verifies the exact live ticket. Detached callbacks cannot
// reuse an admission after the wrapper exits, even if release is uncertain.
export function privateWorkerAdmissionTicket():string|undefined{
 const task=currentTask();if(task)return task.ticket;
 const state=admitted.getStore();return state?.active&&state.lane==="private-worker"?state.ticket:undefined;
}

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
 const state={lane,ticket,active:true};
 try{return await admitted.run(state,work)}
 finally{
  state.active=false;
  const released=await db.$queryRaw<Array<{ok:boolean}>>`SELECT public.hosting_authority_leave(${lane}::text,${ticket}::uuid) AS ok`;
  if(released.length!==1||released[0].ok!==true)throw Error("HOSTING_AUTHORITY_RELEASE_UNCONFIRMED");
 }
}

type Task={worker:PrismaClient;authority:PrismaClient;ticket:string;commandId:string;digest:string;active:boolean};
const delegated=new AsyncLocalStorage<Task>();
export function currentTask(){
 const task=delegated.getStore();
 if(task&&!task.active)throw Error("HOSTING_DELEGATION_EXPIRED");
 return task;
}
export function databaseAuthority(client:PrismaClient){
 const task=currentTask();
 if(!task)return client;
 if(task.worker!==client)throw Error("HOSTING_DELEGATION_IDENTITY");
 return task.authority;
}
export async function withDelegatedHostingTask<T>(input:Omit<Task,"active">,work:()=>Promise<T>){
 if(currentTask()||admitted.getStore())throw Error("HOSTING_DELEGATION_NESTED");
 const task={...input,active:true};
 try{return await delegated.run(task,work)}finally{task.active=false}
}
