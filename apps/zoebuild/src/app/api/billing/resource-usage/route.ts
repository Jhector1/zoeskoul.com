import {prisma} from "@zoeskoul/platform-server/prisma";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const json=(payload:unknown,status=200)=>Response.json(payload,{status,headers:{"Cache-Control":"private, no-store"}});

type CatalogObservation = {
  originalBytes: bigint; originalCount: bigint;
  derivedBytes: bigint; derivedCount: bigint;
  pendingIntentBytes: bigint; pendingIntentCount: bigint;
};
function observedBytes(value:bigint):string {
  if(typeof value!=="bigint"||value<0n)throw new Error("RESOURCE_USAGE_INVALID");
  return value.toString();
}
function observedCount(value:bigint):number {
  if(typeof value!=="bigint"||value<0n||value>BigInt(Number.MAX_SAFE_INTEGER))throw new Error("RESOURCE_USAGE_INVALID");
  return Number(value);
}

/** Catalog observations, not billable totals. One SQL statement supplies a
 * consistent MVCC snapshot. No client-controlled owner, no float byte sums.
 * Variants inherit project ownership through the exact scoped source relation.
 * Pending intents are separate from assets; they can overlap, so do not sum.
 * Archived projects are included. Physical R2 verification is not performed. */
export async function GET(request:Request) {
  let access:Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>;
  try {access=await loadCurrentBuildAccessSnapshot(request,{requireAuthority:true});}
  catch {return json({code:"SESSION_AUTHORITY_UNAVAILABLE"},503);}
  if(!access.userId)return json({code:"UNAUTHORIZED"},401);
  const ownerId=access.userId;
  try {
    const [row]=await prisma.$queryRaw<CatalogObservation[]>`
      WITH owned_projects AS (
        SELECT b.id FROM "BuildProject" b
        JOIN "CodeProject" c ON c.id=b."codeProjectId"
        WHERE c."ownerId"=${ownerId}
      ), owned_assets AS (
        SELECT a.id, a."ownerId", a."buildProjectId", a.sha256, a."byteLength"
        FROM "BuildMediaAsset" a JOIN owned_projects p ON p.id=a."buildProjectId"
        WHERE a."ownerId"=${ownerId}
      ), originals AS (
        SELECT COALESCE(SUM("byteLength"),0)::bigint AS bytes, COUNT(*) AS count FROM owned_assets
      ), derivatives AS (
        SELECT COALESCE(SUM(v."byteLength"),0::bigint) AS bytes, COUNT(*) AS count
        FROM "BuildMediaVariant" v JOIN owned_assets a
        ON v."sourceAssetId"=a.id AND v."ownerId"=a."ownerId"
        AND v."buildProjectId"=a."buildProjectId" AND v."sourceSha256"=a.sha256
      ), pending AS (
        SELECT COALESCE(SUM(i."byteLength"),0::bigint) AS bytes, COUNT(*) AS count
        FROM "BuildManagedBinaryUploadIntent" i JOIN owned_projects p ON p.id=i."buildProjectId"
        WHERE i."ownerId"=${ownerId} AND i.state='pending'
      )
      SELECT originals.bytes AS "originalBytes", originals.count AS "originalCount",
        derivatives.bytes AS "derivedBytes", derivatives.count AS "derivedCount",
        pending.bytes AS "pendingIntentBytes", pending.count AS "pendingIntentCount"
      FROM originals CROSS JOIN derivatives CROSS JOIN pending`;
    if(!row)throw new Error("RESOURCE_USAGE_INVALID");
    return json({status:"partial_observation",observedAt:new Date().toISOString(),
      media:{unit:"bytes",originalCatalogBytes:observedBytes(row.originalBytes),
        originalCatalogCount:observedCount(row.originalCount),derivedCatalogBytes:observedBytes(row.derivedBytes),
        derivedCatalogCount:observedCount(row.derivedCount),
        pendingManagedUploadIntentBytes:observedBytes(row.pendingIntentBytes),
        pendingManagedUploadIntentCount:observedCount(row.pendingIntentCount)},
      coverage:{archivedProjectsIncluded:true,catalogOnly:true,physicalObjectVerification:false,
        sourceHistory:false,pendingUploads:false,pendingManagedIntentStateObserved:true,publishing:false},
      billing:{billableUsage:null,allowance:null,purchasesAvailable:false,enforcementActive:false}});
  } catch {return json({code:"RESOURCE_USAGE_UNAVAILABLE"},503);}
}
