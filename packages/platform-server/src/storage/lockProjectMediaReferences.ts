import type {Prisma} from "@zoeskoul/db";
import type {MultipartScope as ManagedBinaryScope} from "@zoeskoul/storage-core/durableOriginalMultipart";
import {requireWritableMediaProject} from "./prismaBuildMediaCatalog";

/** Shared project reference-write fence for original-media publication into
 * source and destructive purge admission. Do not perform remote I/O here. */
export async function lockProjectMediaReferences(tx:Prisma.TransactionClient,scope:ManagedBinaryScope):Promise<string|null>{
 const rows=await tx.$queryRaw<Array<{codeId:string}>>`SELECT c.id AS "codeId" FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${scope.buildProjectId} AND c."ownerId"=${scope.ownerId} AND b.status<>'archived' AND c."archivedAt" IS NULL FOR UPDATE OF b`;
 if(rows.length!==1)return null;
 await requireWritableMediaProject(tx,scope);
 return rows[0]!.codeId;
}
