import "server-only";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {readGenerationAuthority} from "@zoeskoul/db/zoe-generation-authority";
import {acquireZoeGenerationOwnership} from "@zoeskoul/db/zoe-generation-ownership";
import {isZoeOperationUuid,requireZoeAiBillingOperationId} from "./aiBillingOperationIdentity";
import {GENERATION_GRANT_TTL,GENERATION_RECOVERY_LIMIT,openGenerationGrant,sealGenerationGrant,type GenerationGrant,type GenerationScope} from "./zoeDurableGenerationGrant";

export class ZoeRetainedGenerationError extends Error {
  constructor(readonly code:"GENERATION_REAUTHORIZATION_INVALID"|"GENERATION_REAUTHORIZATION_CONFLICT"|"GENERATION_REAUTHORIZATION_REVOKED"|"GENERATION_REAUTHORIZATION_REQUIRED"){super(code);this.name="ZoeRetainedGenerationError";}
}
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
type Input=Readonly<{userId:string;projectId:string;executionId:string;operationUuid:string;sourceVersion:number;sessionHash:string;funding:GenerationGrant["funding"]}>;
/** Explicit authenticated owner command only. The old task's encrypted body,
 * operation identity, funding, recovery count and approval remain unchanged.
 * Never resurrect a stopped, revoked, terminal or changed-source task. */
export async function reauthorizeRetainedGeneration(client:PrismaClient,input:Input){
  if(!isZoeOperationUuid(input.executionId)||!isZoeOperationUuid(input.operationUuid)||input.operationUuid!==input.operationUuid.toLowerCase()||!Number.isSafeInteger(input.sourceVersion)||input.sourceVersion<0||!/^[a-f0-9]{64}$/.test(input.sessionHash))throw new ZoeRetainedGenerationError("GENERATION_REAUTHORIZATION_INVALID");
  const scope:GenerationScope={rowId:input.executionId,userId:input.userId,projectId:input.projectId,sourceVersion:input.sourceVersion,operationId:requireZoeAiBillingOperationId({supplied:input.operationUuid,purpose:"edit",projectId:input.projectId})};
  const currentAuthority=await readGenerationAuthority(client,{userId:scope.userId,sessionHash:input.sessionHash});
  if(currentAuthority!=="active")throw new ZoeRetainedGenerationError("GENERATION_REAUTHORIZATION_REQUIRED");
  const ownership=await acquireZoeGenerationOwnership(scope.projectId);
  if(!ownership)throw new ZoeRetainedGenerationError("GENERATION_REAUTHORIZATION_CONFLICT");
  try{
    await ownership.check();
    // The project row lock also serializes explicit Stop and all claim epochs.
    return await client.$transaction(async tx=>{
      const owner=await tx.$queryRaw<{id:string}[]>`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${scope.projectId} AND c."ownerId"=${scope.userId} AND c."archivedAt" IS NULL AND b.status<>'archived' AND b."stackId"='tanstack-start-v1' AND c."currentVersion"=${scope.sourceVersion} FOR UPDATE OF b FOR SHARE OF c`;
      if(owner.length!==1)throw new ZoeRetainedGenerationError("GENERATION_REAUTHORIZATION_CONFLICT");
      const row=await tx.buildRun.findUnique({where:{id:scope.rowId},select:{buildProjectId:true,operation:true,status:true,errorCode:true,meta:true}});
      const m=row?.meta;
      if(!row||row.buildProjectId!==scope.projectId||row.operation!=="ai_edit"||row.status!=="running"||row.errorCode!==null||!record(m)||m.kind!=="zoe-agent-execution-v1"||m.userId!==scope.userId||m.operationId!==scope.operationId||m.sourceVersion!==scope.sourceVersion||m.continuationRequested!==true||!m.continuationGrant)throw new ZoeRetainedGenerationError("GENERATION_REAUTHORIZATION_CONFLICT");
      const grant=openGenerationGrant(scope,m.continuationGrant);
      if(grant.funding!==input.funding||grant.recoveries>=GENERATION_RECOVERY_LIMIT)throw new ZoeRetainedGenerationError("GENERATION_REAUTHORIZATION_CONFLICT");
      // Read both authority records using the SAME transaction connection.
      // No network auth fallback, no mutation of the revocation journal.
      const fresh=await readGenerationAuthority(tx,{userId:scope.userId,sessionHash:input.sessionHash});
      if(fresh!=="active")throw new ZoeRetainedGenerationError("GENERATION_REAUTHORIZATION_REQUIRED");
      const old=await readGenerationAuthority(tx,{userId:scope.userId,sessionHash:grant.sessionHash});
      if(old!=="missing"){
        if(old!=="active")throw new ZoeRetainedGenerationError("GENERATION_REAUTHORIZATION_REVOKED");
        if(grant.sessionHash===input.sessionHash&&grant.expiresAt>Date.now())return {executionId:scope.rowId,state:"already-authorized" as const};
        // This is a missing-provenance recovery command, not a general grant renewal.
        throw new ZoeRetainedGenerationError("GENERATION_REAUTHORIZATION_CONFLICT");
      }
      await ownership.check();
      const next=sealGenerationGrant(scope,{...grant,sessionHash:input.sessionHash,expiresAt:Date.now()+GENERATION_GRANT_TTL});
      const {recoveryNextAt:_,recoveryProbes:__,...retained}=m;
      const changed=await tx.buildRun.updateMany({where:{id:scope.rowId,buildProjectId:scope.projectId,operation:"ai_edit",status:"running",errorCode:null},data:{meta:{...retained,continuationGrant:next} as Prisma.InputJsonValue}});
      if(changed.count!==1)throw new ZoeRetainedGenerationError("GENERATION_REAUTHORIZATION_CONFLICT");
      await ownership.check();
      return {executionId:scope.rowId,state:"reauthorized" as const};
    },{isolationLevel:"ReadCommitted"});
  }finally{await ownership.close();}
}

/** Presentation only. No grant data or authority hash leaves the server. The
 * POST command independently repeats all ownership, Stop, funding, lock and
 * revocation checks. A transient read failure is not permission to renew. */
export async function readRetainedGenerationReauthorization(client:PrismaClient,input:Readonly<{userId:string;projectId:string;executionId:string;sourceVersion:number}>) {
  if(!isZoeOperationUuid(input.executionId)||!Number.isSafeInteger(input.sourceVersion)||input.sourceVersion<0)return null;
  const rows=await client.$queryRaw<Array<{meta:unknown}>>`SELECT r.meta FROM "BuildRun" r JOIN "BuildProject" b ON b.id=r."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE r.id=${input.executionId} AND b.id=${input.projectId} AND c."ownerId"=${input.userId} AND c."archivedAt" IS NULL AND b.status<>'archived' AND b."stackId"='tanstack-start-v1' AND c."currentVersion"=${input.sourceVersion} AND r.operation='ai_edit' AND r.status='running' AND r."errorCode" IS NULL AND r.meta->>'kind'='zoe-agent-execution-v1' AND r.meta->>'userId'=${input.userId} AND r.meta->>'sourceVersion'=${String(input.sourceVersion)} AND r.meta->>'continuationRequested'='true' AND r.meta ? 'continuationGrant'`;
  if(rows.length!==1)return null;
  const m=rows[0]!.meta;
  if(!record(m)||m.kind!=="zoe-agent-execution-v1"||m.userId!==input.userId||m.sourceVersion!==input.sourceVersion||m.continuationRequested!==true||typeof m.operationId!=="string"||!m.continuationGrant)return null;
  const prefix=`zb:edit:${input.projectId}:`,operationId=m.operationId.slice(prefix.length);
  if(!isZoeOperationUuid(operationId)||operationId!==operationId.toLowerCase()||m.operationId!==prefix+operationId)return null;
  let grant:GenerationGrant;
  try{grant=openGenerationGrant({rowId:input.executionId,userId:input.userId,projectId:input.projectId,operationId:m.operationId,sourceVersion:input.sourceVersion},m.continuationGrant);}catch{return null;}
  if(grant.recoveries>=GENERATION_RECOVERY_LIMIT||await readGenerationAuthority(client,{userId:input.userId,sessionHash:grant.sessionHash})!=="missing")return null;
  return {executionId:input.executionId,operationId,sourceVersion:input.sourceVersion};
}
