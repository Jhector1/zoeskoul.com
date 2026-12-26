/** AI4B3A: transactional catalog rules; database and authentication stay server-side. */
import {parseBuildMediaAsset, parseBuildMediaScope, type BuildMediaAsset,
  type BuildMediaProjectScope} from "@zoeskoul/build-contracts";
import {BuildMediaStorageError, type BuildMediaMetadataRepository,
  type BuildMediaOwnershipReader} from "./projectMediaStorage";

/** Exact persistence conversion: retain numbers in public JSON, bigint in SQL.
 * Safe-integer byte lengths cover R2's object capacity without precision loss. */
export function originalMediaByteLengthFromDatabase(value:bigint):number {
  if(typeof value!=="bigint"||value<1n||value>BigInt(Number.MAX_SAFE_INTEGER))
    throw new BuildMediaStorageError("BUILD_MEDIA_SIZE_INVALID");
  return Number(value);
}
export function originalMediaByteLengthToDatabase(value:number):bigint {
  if(!Number.isSafeInteger(value)||value<1)throw new BuildMediaStorageError("BUILD_MEDIA_SIZE_INVALID");
  return BigInt(value);
}

export type MediaCatalogRecord = Readonly<{
  id: string; buildProjectId: string; ownerId: string; objectKey: string;
  sha256: string; kind: string; origin: string; visibility: string; state: string;
  mimeType: string; byteLength: number; width: number|null; height: number|null;
  durationMs: number|null; altText: string|null; providerId: string|null; modelId: string|null;
  originalFileName?: string|null;
}>;

/** Atomically reserve on an active owned project, then promote only the exact pending identity. */
export interface DurableMediaCatalogPort {
  lookupProjectOwner(buildProjectId: string): Promise<Readonly<{ownerId:string;archivedAt:Date|null}>|null>;
  findScoped(scope:BuildMediaProjectScope, assetId:string):Promise<MediaCatalogRecord|null>;
  reserveImmutable(row:MediaCatalogRecord): Promise<MediaCatalogRecord|null>;
  commitImmutable(row:MediaCatalogRecord): Promise<MediaCatalogRecord|null>;
  listScoped(scope:BuildMediaProjectScope,cursor:string|null,take:number):Promise<readonly MediaCatalogRecord[]>;
}

export function createDurableBuildMediaCatalog(port:DurableMediaCatalogPort): Readonly<{
  ownership: BuildMediaOwnershipReader; catalog: BuildMediaMetadataRepository;
  list(scope:BuildMediaProjectScope,cursor:string|null):Promise<Readonly<{
    items:readonly BuildMediaAsset[];nextCursor:string|null;
  }>>;
}> {
  async function validOwner(scope:BuildMediaProjectScope):Promise<void> {
    const project=await port.lookupProjectOwner(scope.buildProjectId);
    if(!project || project.archivedAt!==null || project.ownerId!==scope.ownerId)
      throw new BuildMediaStorageError("BUILD_MEDIA_ACCESS_DENIED");
  }
  function fromRow(row:MediaCatalogRecord, scope:BuildMediaProjectScope):BuildMediaAsset {
    return parseBuildMediaAsset({
      id:row.id,scope:{buildProjectId:row.buildProjectId,ownerId:row.ownerId},
      objectKey:row.objectKey,sha256:row.sha256,kind:row.kind,...(row.origin==="managed"?{origin:"uploaded",managedOriginal:true}:{origin:row.origin}),
      visibility:row.visibility,state:row.state,mimeType:row.mimeType,
      byteLength:row.byteLength,width:row.width,height:row.height,
      durationMs:row.durationMs,altText:row.altText,providerId:row.providerId,modelId:row.modelId,
      ...(row.originalFileName!=null?{originalFileName:row.originalFileName}:{}),
    },scope);
  }
  function same(a:BuildMediaAsset,b:BuildMediaAsset):boolean {
    return a.id===b.id && a.objectKey===b.objectKey && a.sha256===b.sha256 &&
      a.mimeType===b.mimeType && a.byteLength===b.byteLength && a.kind===b.kind &&
      a.origin===b.origin && a.visibility===b.visibility && a.state===b.state &&
      a.width===b.width && a.height===b.height && a.durationMs===b.durationMs &&
      a.altText===b.altText && a.providerId===b.providerId && a.modelId===b.modelId && a.originalFileName===b.originalFileName;
  }
  function toRow(asset:BuildMediaAsset):MediaCatalogRecord {
    const trusted=parseBuildMediaScope(asset.scope);
    const safe=parseBuildMediaAsset(asset,trusted);
    if(safe.managedOriginal)throw new BuildMediaStorageError("BUILD_MEDIA_IMMUTABLE_CONFLICT");
    return {
      id:safe.id,buildProjectId:trusted.buildProjectId,ownerId:trusted.ownerId,
      objectKey:safe.objectKey,sha256:safe.sha256,kind:safe.kind,origin:safe.origin,
      visibility:safe.visibility,state:"pending",mimeType:safe.mimeType,
      byteLength:safe.byteLength,width:safe.width,height:safe.height,
      durationMs:safe.durationMs,altText:safe.altText,providerId:safe.providerId,modelId:safe.modelId,
      ...(safe.originalFileName!==undefined?{originalFileName:safe.originalFileName}:{}),
    };
  }
  function verifyRow(asset:BuildMediaAsset,row:MediaCatalogRecord|null) {
    if(!row || row.ownerId!==asset.scope.ownerId || row.buildProjectId!==asset.scope.buildProjectId ||
        (row.state!=="pending" && row.state!=="ready"))
      throw new BuildMediaStorageError("BUILD_MEDIA_IMMUTABLE_CONFLICT");
    const checked=fromRow({...row,state:"ready"},asset.scope);
    if(!same(asset,checked))throw new BuildMediaStorageError("BUILD_MEDIA_IMMUTABLE_CONFLICT");
    return checked;
  }
  return {
    ownership: {
      async getActiveProjectOwnerId(id) {
        // Fail closed on missing/archived projects, no grants inferred.
        const project=await port.lookupProjectOwner(id);
        return project && project.archivedAt===null ? project.ownerId : null;
      },
    },
    async list(scope,cursor) {
      const trusted=parseBuildMediaScope(scope);
      await validOwner(trusted);
      if (cursor!==null) {
        // Cursor must be one of this owner's project assets.
        if (!/^[A-Za-z0-9_-]{10,128}$/.test(cursor) ||
            (await port.findScoped(trusted,cursor))?.state!=="ready")
          throw new BuildMediaStorageError("BUILD_MEDIA_CURSOR_INVALID");
      }
      const rows=await port.listScoped(trusted,cursor,41);
      if (rows.length>41)throw new BuildMediaStorageError("BUILD_MEDIA_CATALOG_RESULT_INVALID");
      const items=rows.slice(0,40).map(r=>fromRow(r,trusted));
      return {items,nextCursor:rows.length>40 ? items.at(-1)!.id : null};
    },
    catalog: {
      async find(scope,assetId) {
        const trusted=parseBuildMediaScope(scope);
        await validOwner(trusted);
        const row=await port.findScoped(trusted,assetId);
        return row && row.state!=="pending" && row.state!=="purging" ? fromRow(row,trusted) : null;
      },
      async reserve(asset) {
        const row=toRow(asset);
        await validOwner(asset.scope);
        const reserved=await port.reserveImmutable(row);
        verifyRow(asset,reserved);
        return reserved!.state === "ready" ? "ready" : "pending";
      },
      async commit(asset) {
        const row=toRow(asset);
        await validOwner(asset.scope);
        const committed=await port.commitImmutable(row);
        const checked=verifyRow(asset,committed);
        if(committed!.state!=="ready")throw new BuildMediaStorageError("BUILD_MEDIA_CATALOG_RESULT_INVALID");
        return checked;
      },
    },
  };
}
