import "server-only";
import type {PrismaClient} from "@zoeskoul/db";
/** Update the existing view timestamp without advancing the saved-source updatedAt. */
export async function recordOwnedProjectView(client:PrismaClient,ownerId:string,projectId:string){
 return client.$executeRaw`UPDATE "CodeProject" AS cp SET "lastOpenedAt"=CURRENT_TIMESTAMP FROM "BuildProject" AS bp WHERE bp."codeProjectId"=cp.id AND bp.id=${projectId} AND cp."ownerId"=${ownerId} AND cp."archivedAt" IS NULL AND bp.status::text <> 'archived' AND (cp."lastOpenedAt" IS NULL OR cp."lastOpenedAt" < CURRENT_TIMESTAMP - INTERVAL '30 seconds')`;
}
