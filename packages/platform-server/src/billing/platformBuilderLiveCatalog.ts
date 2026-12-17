import type {PrismaClient} from "@zoeskoul/db";
import {assertLiveBuilderCatalog,type LiveBuilderPrice} from "./platformBuilderPlans";
import {readOptionalPolicyRevision,publishPolicyRevisionInTransaction} from "./platformCapabilityPolicy";
import {bindReviewedBuilderPricesInTransaction,readReviewedBuilderCatalog} from "./platformBuilderPaidPeriod";
import {readBuilderCommercialRevision} from "./platformBuilderCommercialPolicy";

export type BuilderLiveCatalogSelection=Readonly<{schemaVersion:1;catalogRevisionId:string}>;
const product="builder_live_catalog" as const;
export function parseBuilderLiveCatalogSelection(value:unknown):BuilderLiveCatalogSelection {
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).sort().join(",")!=="catalogRevisionId,schemaVersion")throw Error("BUILDER_LIVE_CATALOG_SELECTION_INVALID");
  const v=value as Record<string,unknown>;
  if(v.schemaVersion!==1||typeof v.catalogRevisionId!=="string"||! /^[a-f0-9]{64}$/.test(v.catalogRevisionId))throw Error("BUILDER_LIVE_CATALOG_SELECTION_INVALID");
  return {schemaVersion:1,catalogRevisionId:v.catalogRevisionId};
}
export function readBuilderLiveCatalogSelection(client:Pick<PrismaClient,"$queryRaw">){
  return readOptionalPolicyRevision(client,product,parseBuilderLiveCatalogSelection);
}
/** Absence alone permits the original reviewed release bootstrap. A corrupt
 * head or database failure is not permission to sell an older revision. */
export async function resolveBuilderLiveCatalogRevision(client:Pick<PrismaClient,"$queryRaw">,bootstrap:string|null):Promise<string|null>{
  const selected=await readBuilderLiveCatalogSelection(client);
  return selected?selected.configuration.catalogRevisionId:bootstrap;
}
/** The Admin caller has verified live Stripe product identity and restricted
 * portal configuration. Bind all prices and publish the head in ONE tx.
 * A stale Admin or changed proposal cannot leave partial bindings behind. */
export async function publishBuilderLiveCatalog(input:{client:PrismaClient;expectedRevisionId:string|null;commercialRevisionId:string;actorId:string;catalogRevisionId:string;prices:readonly LiveBuilderPrice[]}){
  const configuration=parseBuilderLiveCatalogSelection({schemaVersion:1,catalogRevisionId:input.catalogRevisionId});
  return input.client.$transaction(async tx=>{
    // Lock the proposal head until the selection commits. The shared CAS
    // publisher also updates this row, so concurrent proposal edits serialize.
    const heads=await tx.$queryRaw<Array<{revisionId:string}>>`SELECT "revisionId" FROM "PlatformCapabilityPolicyHead" WHERE product='builder_commercial' FOR SHARE`;
    if(heads.length!==1||heads[0]?.revisionId!==input.commercialRevisionId)throw Error("BUILDER_CAPABILITY_REVISION_CONFLICT");
    const commercial=await readBuilderCommercialRevision(tx);
    if(commercial.id!==input.commercialRevisionId)throw Error("BUILDER_CAPABILITY_REVISION_CONFLICT");
    const revision=await tx.platformBuilderCatalogRevision.findUniqueOrThrow({where:{id:configuration.catalogRevisionId}});
    const plans=readReviewedBuilderCatalog(revision);
    if(plans.some(p=>{const offer=commercial.configuration.paidOffers[p.key];return offer.unitAmountMinor!==p.unitAmountMinor||offer.monthlyCredits!==p.monthlyCredits||offer.nativeStorageBytes!==p.nativeStorageBytes;}))throw Error("BUILDER_COMMERCIAL_OFFER_PRICE_MISMATCH");
    const bindings=await bindReviewedBuilderPricesInTransaction(tx,revision.id);
    assertLiveBuilderCatalog({revisionId:revision.id,plans,bindings,prices:input.prices});
    return publishPolicyRevisionInTransaction({client:tx,expectedRevisionId:input.expectedRevisionId,actorId:input.actorId,configuration},product,parseBuilderLiveCatalogSelection);
  },{isolationLevel:"ReadCommitted"});
}
