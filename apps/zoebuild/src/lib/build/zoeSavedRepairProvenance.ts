import "server-only";
import type {Prisma} from "@zoeskoul/db";
import {scopeForCodeProject} from "./zoeVersionChatScope";
import {readZoeRepairProvenance,readZoeAppliedRepairRevision} from "./zoeSavedRepairScope";

/** The exact successful commit receipt remains after the encrypted draft is compacted. */
export async function readOwnedCurrentAgentAppliedRevision(client:Pick<Prisma.TransactionClient,"$queryRaw">,input:{userId:string;projectId:string;sourceVersion:number}){
 if(input.sourceVersion<2)return null;
 const rows=await client.$queryRaw<Array<{outcome:unknown;meta:unknown}>>`
  SELECT d."commitOutcome" AS outcome,c.meta FROM "ZoeBuildAgentCheckpoint" d
  JOIN "BuildProject" b ON b.id=d."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId"
  WHERE b.id=${input.projectId} AND d."userId"=${input.userId} AND c."ownerId"=${input.userId}
   AND b.status<>'archived' AND c."archivedAt" IS NULL AND c."currentVersion"=${input.sourceVersion}
   AND d."sourceVersion"=${input.sourceVersion-1} AND d."commitOutcome"->>'sourceVersion'=${String(input.sourceVersion)} LIMIT 2`;
 if(rows.length!==1)return null;
 const row=rows[0]!,outcome=row.outcome as {format?:unknown;sourceVersion?:unknown;repairProvenance?:unknown;chatReceiptStored?:unknown}|null;
 if(!outcome||outcome.format!==1||outcome.sourceVersion!==input.sourceVersion||outcome.chatReceiptStored!==true)return null;
 const p=readZoeRepairProvenance(outcome.repairProvenance,input.sourceVersion);
 if(!p)return null;
 const {savedVersion}=scopeForCodeProject(input.sourceVersion,row.meta);
 return readZoeAppliedRepairRevision({projectId:input.projectId,sourceVersion:input.sourceVersion,activeSavedVersion:savedVersion,previousSavedVersion:p.previousSavedVersion,editedPaths:p.paths,repairClosed:p.repairClosed},input.projectId,input.sourceVersion,savedVersion);
}
