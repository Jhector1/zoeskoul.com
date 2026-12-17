import "server-only";
import {createHash,randomUUID} from "node:crypto";
import {prisma} from "@zoeskoul/platform-server/prisma";
import type {CandidateCommerceScope} from "@zoeskoul/build-executor-contracts";

const MAX_GRANTS=32, MAX_REQUESTS=160, MAX_READS=40;
export type CandidateGrant={id:string;nonce:string;projectId:string;ownerId:string;binding:string;productRequired:boolean;requests:number;reads:number;successfulReads:number;observedMethods:Record<string,number>;images:string[];busyToken:string|null};
function id(scope:CandidateCommerceScope){return createHash("sha256").update(JSON.stringify([scope.actorKey,scope.projectId,scope.sourceVersion,scope.verificationId,scope.snapshotSha256])).digest("hex");}
/** The database clock, unique scope and conditional updates are authoritative
 * across processes. Never hold a DB transaction while performing provider IO. */
export async function createCandidateGrant(scope:CandidateCommerceScope,ownerId:string,binding:string,productRequired:boolean):Promise<CandidateGrant>{
 const nonce=randomUUID(),key=id(scope);
 return prisma.$transaction(async tx=>{
  await tx.$queryRaw`SELECT 1::int AS locked FROM (SELECT pg_advisory_xact_lock(174920031, 31827)) AS lock`;
  await tx.$executeRaw`DELETE FROM "ZoeBuildCandidateCommerceGrant" WHERE "expiresAt"<=clock_timestamp()`;
  const rows=await tx.$queryRaw<CandidateGrant[]>`INSERT INTO "ZoeBuildCandidateCommerceGrant" (id,nonce,"projectId","ownerId",binding,"productRequired","expiresAt") SELECT ${key},${nonce},${scope.projectId},${ownerId},${binding},${productRequired},clock_timestamp()+interval '15 minutes' WHERE (SELECT count(*) FROM "ZoeBuildCandidateCommerceGrant")<${MAX_GRANTS} ON CONFLICT (id) DO NOTHING RETURNING *`;
  if(rows.length!==1)throw Error("Candidate commerce authority denied.");return rows[0]!;
 });
}
export async function readCandidateGrant(scope:CandidateCommerceScope):Promise<CandidateGrant|null>{
 const rows=await prisma.$queryRaw<CandidateGrant[]>`SELECT * FROM "ZoeBuildCandidateCommerceGrant" WHERE id=${id(scope)} AND "expiresAt">clock_timestamp()`;return rows[0]??null;
}
export async function claimCandidateGrant(scope:CandidateCommerceScope,read:boolean):Promise<CandidateGrant|null>{
 const token=randomUUID();
 const rows=await prisma.$queryRaw<CandidateGrant[]>`UPDATE "ZoeBuildCandidateCommerceGrant" SET "busyToken"=${token},requests=requests+1,reads=reads+CASE WHEN ${read} THEN 1 ELSE 0 END WHERE id=${id(scope)} AND "expiresAt">clock_timestamp() AND "busyToken" IS NULL AND requests<${MAX_REQUESTS} AND (NOT ${read} OR reads<${MAX_READS}) RETURNING *`;
 return rows[0]??null;
}
export async function finishCandidateGrant(g:CandidateGrant,observed?:{images:string[];observedMethods:Record<string,number>;successfulReads:number}):Promise<boolean>{
 if(!g.busyToken)return false;
 const count=observed?await prisma.$executeRaw`UPDATE "ZoeBuildCandidateCommerceGrant" SET "busyToken"=NULL,images=${JSON.stringify(observed.images)}::jsonb,"observedMethods"=${JSON.stringify(observed.observedMethods)}::jsonb,"successfulReads"=${observed.successfulReads} WHERE id=${g.id} AND nonce=${g.nonce} AND "busyToken"=${g.busyToken} AND "expiresAt">clock_timestamp()`:
 await prisma.$executeRaw`UPDATE "ZoeBuildCandidateCommerceGrant" SET "busyToken"=NULL WHERE id=${g.id} AND nonce=${g.nonce} AND "busyToken"=${g.busyToken} AND "expiresAt">clock_timestamp()`;
 return count===1;
}
export async function closeCandidateGrant(g:CandidateGrant):Promise<void>{await prisma.$executeRaw`DELETE FROM "ZoeBuildCandidateCommerceGrant" WHERE id=${g.id} AND nonce=${g.nonce}`;}
export function sameCandidateGrant(a:CandidateGrant|null,b:CandidateGrant):boolean{return !!a&&a.id===b.id&&a.nonce===b.nonce;}
