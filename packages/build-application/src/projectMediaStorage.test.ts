import {ZOEBUILD_PROJECT_LIMITS, ZOEBUILD_MEDIA_LIMITS} from "@zoeskoul/build-contracts";
import { describe, it, expect } from "vitest";
import {
  authorizeBuildMediaOwner, assertBuildMediaImageSignature,
  ingestPrivateBuildMediaImage, readPrivateBuildMediaImage,
  ingestPrivateBuildMediaVideo, readPrivateBuildMedia, ingestPrivateBuildProjectFile, assertPrivateProjectFile,
  type BuildMediaMetadataRepository, type BuildMediaPrivateObjectStore,
} from "./projectMediaStorage";
import type { BuildMediaAsset } from "@zoeskoul/build-contracts";

const scope = { ownerId: "user_12345678", buildProjectId: "cm3project12345678" };
const assetId = "asset_123456789";
const png = Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,1,0,0,0,1]);
function harness() {
  const objects = new Map<string, Uint8Array>();
  const rows = new Map<string, BuildMediaAsset>();
  const pending=new Map<string,BuildMediaAsset>();
  let puts = 0;
  const store: BuildMediaPrivateObjectStore = {
    async putIfAbsent({key,bytes}) { expect([...pending.values()].some(a=>a.objectKey===key)).toBe(true); puts++; if (objects.has(key)) return "already-exists"; objects.set(key,Uint8Array.from(bytes));return "created"; },
    async read(key) { return objects.get(key) ?? null; },
  };
  const catalog: BuildMediaMetadataRepository = {
    async find(s,id) { expect(s).toEqual(scope); return rows.get(id) ?? null; },
    async reserve(asset) {
      const found=rows.get(asset.id)??pending.get(asset.id);
      if(found && JSON.stringify(found)!==JSON.stringify(asset))throw Error("BUILD_MEDIA_IMMUTABLE_CONFLICT");
      if(rows.has(asset.id))return "ready";
      pending.set(asset.id,asset);return "pending";
    },
    async commit(asset) {
      expect(objects.has(asset.objectKey)).toBe(true);
      if(!pending.has(asset.id)&&!rows.has(asset.id))throw Error("missing reservation");
      rows.set(asset.id,asset);pending.delete(asset.id);return asset;
    },
  };
  const inspector = { async inspect(_bytes: Uint8Array) { return {mimeType:"image/png",width:1,height:1}; } };
  const access = {actorUserId:scope.ownerId,buildProjectId:scope.buildProjectId,ownership:{getActiveProjectOwnerId:async()=>scope.ownerId}};
  const input = {...access,assetId,origin:"generated" as const,providerId:"sample-provider",modelId:"image/model",bytes:png,altText:"A chessboard",store,catalog,inspector};
  return { objects,rows,pending,input,access,store,catalog,inspector, get puts(){return puts;} };
}

describe("AI4B1 authenticated immutable private media service",()=>{
  it("authorizes only active owner using database-derived ownership",async()=>{
    const ownership={getActiveProjectOwnerId:async()=>scope.ownerId};
    await expect(authorizeBuildMediaOwner({actorUserId:scope.ownerId,buildProjectId:scope.buildProjectId,ownership})).resolves.toEqual(scope);
    await expect(authorizeBuildMediaOwner({actorUserId:"another_user",buildProjectId:scope.buildProjectId,ownership})).rejects.toThrow("BUILD_MEDIA_ACCESS_DENIED");
  });
  it("gives identical access errors for missing and archived projects",async()=>{
    const ownership={getActiveProjectOwnerId:async()=>null};
    await expect(authorizeBuildMediaOwner({actorUserId:scope.ownerId,buildProjectId:scope.buildProjectId,ownership})).rejects.toThrow("BUILD_MEDIA_ACCESS_DENIED");
  });
  it("rejects invalid credentials and forged project identifiers",async()=>{
    const ownership={getActiveProjectOwnerId:async()=>scope.ownerId};
    await expect(authorizeBuildMediaOwner({actorUserId:"../../root",buildProjectId:scope.buildProjectId,ownership})).rejects.toThrow("BUILD_MEDIA_ACCESS_DENIED");
  });
  it("checks image signatures and rejects script masquerading as PNG",()=>{
    expect(()=>assertBuildMediaImageSignature(png,"image/png")).not.toThrow();
    expect(()=>assertBuildMediaImageSignature(new TextEncoder().encode("<svg onload=alert(1)>"),"image/png")).toThrow("BUILD_MEDIA_SIGNATURE_INVALID");
  });
  it("rejects mismatched image MIME",()=>{
    expect(()=>assertBuildMediaImageSignature(png,"image/jpeg")).toThrow("BUILD_MEDIA_SIGNATURE_INVALID");
  });
  it("stores private digest-keyed asset with trusted image metadata",async()=>{
    const h=harness(); const asset=await ingestPrivateBuildMediaImage(h.input);
    expect(asset.visibility).toBe("private");
    expect(asset.objectKey).toMatch(/^project-media\/user_12345678\/cm3project12345678\/asset_123456789\/[a-f0-9]{64}$/);
    expect(asset.byteLength).toBe(png.length);
    expect(asset.width).toBe(1);
    expect(h.puts).toBe(1);
  });
  it("returns committed asset for identical retry without rewriting object",async()=>{
    const h=harness(); const a=await ingestPrivateBuildMediaImage(h.input);
    const b=await ingestPrivateBuildMediaImage(h.input);
    expect(a).toEqual(b);expect(h.puts).toBe(1);
  });
  it("does not confirm an idempotent retry when stored bytes are missing",async()=>{
    const h=harness();const asset=await ingestPrivateBuildMediaImage(h.input);
    h.objects.delete(asset.objectKey);
    await expect(ingestPrivateBuildMediaImage(h.input)).rejects.toThrow("BUILD_MEDIA_OBJECT_INTEGRITY_FAILURE");
  });
  it("rejects conflicting asset ID and preserves original",async()=>{
    const h=harness();await ingestPrivateBuildMediaImage(h.input);
    const changed=Uint8Array.from([...png,33]);
    await expect(ingestPrivateBuildMediaImage({...h.input,bytes:changed})).rejects.toThrow("BUILD_MEDIA_IMMUTABLE_CONFLICT");
    expect(h.puts).toBe(1);
  });
  it("rejects unverified provider provenance",async()=>{
    const h=harness();await expect(ingestPrivateBuildMediaImage({...h.input,providerId:null})).rejects.toThrow();
  });
  it("rejects oversized generated images before decoding or storage",async()=>{
    const h=harness();
    let inspected=false;
    await expect(ingestPrivateBuildMediaImage({...h.input,bytes:new Uint8Array(ZOEBUILD_MEDIA_LIMITS.restrictedImageBytes+1),inspector:{inspect:async()=>{inspected=true;throw Error("unexpected decode");}}})).rejects.toThrow("BUILD_MEDIA_SIZE_INVALID");
    expect(inspected).toBe(false);
    expect(h.puts).toBe(0);
  });
  it("supports authenticated uploaded image provenance",async()=>{
    const h=harness();const asset=await ingestPrivateBuildMediaImage({...h.input,origin:"uploaded",providerId:null,modelId:null});
    expect(asset.origin).toBe("uploaded");
  });
  it("refuses cross-project catalog rows",async()=>{
    const h=harness();const a=await ingestPrivateBuildMediaImage(h.input);
    h.rows.set(assetId,{...a,scope:{...scope,ownerId:"another_user"}});
    await expect(readPrivateBuildMediaImage({...h.access,assetId,store:h.store,catalog:h.catalog})).rejects.toThrow("BUILD_MEDIA_SCOPE_MISMATCH");
  });
  it("reads only matching private asset and verifies content digest",async()=>{
    const h=harness();const a=await ingestPrivateBuildMediaImage(h.input);
    const read=await readPrivateBuildMediaImage({...h.access,assetId,store:h.store,catalog:h.catalog});
    expect(read?.asset).toEqual(a);expect(read?.bytes).toEqual(png);
  });
  it("rejects tampered object bytes",async()=>{
    const h=harness();const a=await ingestPrivateBuildMediaImage(h.input);
    h.objects.set(a.objectKey,Uint8Array.from([...png.slice(0,-1),42]));
    await expect(readPrivateBuildMediaImage({...h.access,assetId,store:h.store,catalog:h.catalog})).rejects.toThrow("BUILD_MEDIA_OBJECT_INTEGRITY_FAILURE");
  });
  it("rejects storage object collision despite matching key",async()=>{
    const h=harness();h.objects.set("some",png);
    const store:BuildMediaPrivateObjectStore={async putIfAbsent(){return "already-exists";},async read(){return new Uint8Array([1,2]);}};
    await expect(ingestPrivateBuildMediaImage({...h.input,store})).rejects.toThrow("BUILD_MEDIA_OBJECT_COLLISION");
  });
  it("rejects oversized object before object-store invocation",async()=>{
    const h=harness();await expect(ingestPrivateBuildMediaImage({...h.input,bytes:new Uint8Array(ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes+1)})).rejects.toThrow("BUILD_MEDIA_SIZE_INVALID");
    expect(h.puts).toBe(0);
  });
  it("rejects unverified decoded metadata",async()=>{
    const h=harness();await expect(ingestPrivateBuildMediaImage({...h.input,inspector:{async inspect(){return {mimeType:"image/png",width:0,height:1};}}})).rejects.toThrow();
  });
  it("does not write when reservation fails",async()=>{
    const h=harness();const catalog={...h.catalog,reserve:async()=>{throw Error("denied");}};
    await expect(ingestPrivateBuildMediaImage({...h.input,catalog})).rejects.toThrow("denied");
    expect(h.puts).toBe(0);expect(h.rows.size).toBe(0);
  });
  it("recovers a lost object response without another identity or exposing pending bytes",async()=>{
    const h=harness();const store={...h.store,putIfAbsent:async(input:Parameters<BuildMediaPrivateObjectStore["putIfAbsent"]>[0])=>{await h.store.putIfAbsent(input);throw Error("lost response");}};
    await expect(ingestPrivateBuildMediaImage({...h.input,store})).rejects.toThrow("lost response");
    expect(h.pending.size).toBe(1);expect(h.rows.size).toBe(0);expect(h.objects.size).toBe(1);
    await expect(readPrivateBuildMediaImage({...h.access,assetId,store:h.store,catalog:h.catalog})).resolves.toBeNull();
    const asset=await ingestPrivateBuildMediaImage(h.input);
    expect(h.pending.size).toBe(0);expect(h.rows.get(asset.id)).toEqual(asset);expect(h.objects.size).toBe(1);
  });
  it("does not mark a corrupted newly created object ready",async()=>{
    const h=harness();const store={...h.store,read:async()=>Uint8Array.of(1)};
    await expect(ingestPrivateBuildMediaImage({...h.input,store})).rejects.toThrow("BUILD_MEDIA_OBJECT_COLLISION");
    expect(h.rows.size).toBe(0);expect(h.pending.size).toBe(1);
  });
  it("returns missing media as null, not an arbitrary storage object",async()=>{
    const h=harness();await expect(readPrivateBuildMediaImage({...h.access,assetId,store:h.store,catalog:h.catalog})).resolves.toBe(null);
  });
});


describe("generated private video storage",()=>{
  const video=Uint8Array.of(0,0,0,12,102,116,121,112,105,115,111,109);
  const input=(h:ReturnType<typeof harness>)=>({...h.input,bytes:video,inspector:{async inspect(){return {mimeType:"video/mp4" as const,width:1280,height:720,durationMs:5000};}}});
  it("reuses immutable storage and returns identical video on retry",async()=>{
    const h=harness();const a=await ingestPrivateBuildMediaVideo(input(h));
    expect(a).toMatchObject({kind:"video",mimeType:"video/mp4",durationMs:5000,visibility:"private"});
    expect(await ingestPrivateBuildMediaVideo(input(h))).toEqual(a);expect(h.puts).toBe(1);
    const args={...h.access,assetId,store:h.store,catalog:h.catalog};
    expect(await readPrivateBuildMedia(args)).toEqual({asset:a,bytes:video});
    await expect(readPrivateBuildMediaImage(args)).rejects.toThrow("BUILD_MEDIA_PRIVATE_IMAGE_REQUIRED");
    h.objects.set(a.objectKey,new Uint8Array(video.length));
    await expect(readPrivateBuildMedia(args)).rejects.toThrow("BUILD_MEDIA_OBJECT_INTEGRITY_FAILURE");
  });
  it("stores validated 360p video metadata without upscaling",async()=>{
    const h=harness(),v=input(h);
    expect(await ingestPrivateBuildMediaVideo({...v,inspector:{async inspect(){return {mimeType:"video/mp4" as const,width:640,height:360,durationMs:5000};}}})).toMatchObject({width:640,height:360});
  });
  it("rejects over-budget generated video before decoding or acquiring a hold",async()=>{
    const h=harness(),v=input(h);
    const bytes=new Uint8Array(ZOEBUILD_MEDIA_LIMITS.generatedVideoBytes+1);
    await expect(ingestPrivateBuildMediaVideo({...v,bytes,inspector:{async inspect(){throw Error("INSPECTOR_MUST_NOT_RUN");}}})).rejects.toThrow("BUILD_MEDIA_SIZE_INVALID");
    expect(h.puts).toBe(0);expect(h.pending.size).toBe(0);expect(h.rows.size).toBe(0);
  });
  it("rejects a failed inspector, forged ownership and oversized input before writes",async()=>{
    const h=harness(),v=input(h);
    await expect(ingestPrivateBuildMediaVideo({...v,inspector:{async inspect(){throw Error("invalid");}}})).rejects.toThrow();
    await expect(ingestPrivateBuildMediaVideo({...v,actorUserId:"other_user"})).rejects.toThrow("BUILD_MEDIA_ACCESS_DENIED");
    await expect(ingestPrivateBuildMediaVideo({...v,bytes:new Uint8Array(ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes+1)})).rejects.toThrow("BUILD_MEDIA_SIZE_INVALID");
    expect(h.puts).toBe(0);
  });
});


describe("canonical private project file storage",()=>{
  it("uses the same immutable catalog and verified object bytes on retry",async()=>{
    const h=harness();const bytes=new TextEncoder().encode("name,quantity\nApple,12");
    const input={...h.access,assetId,originalFileName:"inventory.csv",mimeType:"text/csv",bytes,store:h.store,catalog:h.catalog};
    const a=await ingestPrivateBuildProjectFile(input);
    expect(a).toMatchObject({kind:"file",origin:"uploaded",originalFileName:"inventory.csv",width:null,height:null});
    expect(await ingestPrivateBuildProjectFile(input)).toEqual(a);expect(h.puts).toBe(1);
    expect(await readPrivateBuildMedia(input,"file")).toEqual({asset:a,bytes});
    await expect(readPrivateBuildMediaImage(input)).rejects.toThrow();
    await expect(ingestPrivateBuildProjectFile({...input,originalFileName:"different.csv"})).rejects.toThrow("BUILD_MEDIA_IMMUTABLE_CONFLICT");
    h.objects.set(a.objectKey,new Uint8Array(bytes.length));
    await expect(readPrivateBuildMedia(input,"file")).rejects.toThrow("BUILD_MEDIA_OBJECT_INTEGRITY_FAILURE");
  });
  it("rejects unsafe names, bad headers, binary text, invalid JSON and foreign ownership",async()=>{
    const h=harness(),bytes=new TextEncoder().encode("test");
    for(const [name,mime] of [["../x.txt","text/plain"],["x.pdf","application/pdf"],["x.json","application/json"],["x.zip","application/zip"],["x.html","text/html"]])expect(()=>assertPrivateProjectFile(bytes,name,mime)).toThrow();
    expect(()=>assertPrivateProjectFile(Uint8Array.of(255,0),"x.txt","text/plain")).toThrow();
    await expect(ingestPrivateBuildProjectFile({...h.access,actorUserId:"another_user",assetId,originalFileName:"x.txt",mimeType:"text/plain",bytes,store:h.store,catalog:h.catalog})).rejects.toThrow("BUILD_MEDIA_ACCESS_DENIED");
    expect(h.puts).toBe(0);
  });
});

it("never passes an original-only uploaded raster into bounded processing reads",async()=>{
  const h=harness();const a=await ingestPrivateBuildMediaImage({...h.input,origin:"uploaded",providerId:null,modelId:null});
  h.rows.set(assetId,{...a,width:9151,height:7259});
  let reads=0;
  const store={...h.store,async read(){reads++;return png;}};
  await expect(readPrivateBuildMediaImage({...h.access,assetId,store,catalog:h.catalog})).rejects.toThrow("BUILD_MEDIA_ORIGINAL_PROCESSING_REQUIRED");
  expect(reads).toBe(0);
  expect(h.rows.get(assetId)?.width).toBe(9151);
});

it("allows the bounded local-only derivative reader but not public original reads",async()=>{
 const {readPrivateBuildMediaForLocalVariant}=await import("./projectMediaStorage");
 const h=harness();const a=await ingestPrivateBuildMediaImage({...h.input,origin:"uploaded",providerId:null,modelId:null});
 h.rows.set(assetId,{...a,width:9151,height:7259});
 const input={...h.access,assetId,store:h.store,catalog:h.catalog};
 await expect(readPrivateBuildMediaForLocalVariant(input)).resolves.toMatchObject({asset:{width:9151,height:7259}});
 await expect(readPrivateBuildMediaImage(input)).rejects.toThrow("BUILD_MEDIA_ORIGINAL_PROCESSING_REQUIRED");
 h.rows.set(assetId,{...a,width:12000,height:12000});
 await expect(readPrivateBuildMediaForLocalVariant(input)).rejects.toThrow("BUILD_MEDIA_LOCAL_VARIANT_SOURCE_INVALID");
});
