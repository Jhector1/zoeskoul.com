import {describe,it,expect,vi} from "vitest";
import {ensurePrivateBuildMediaVariant} from "./projectMediaOptimization";
import {buildMediaObjectKey,planBuildMediaOptimization,type BuildMediaAsset} from "@zoeskoul/build-contracts";
import {commitPrivateBuildMediaVariant,readPrivateBuildMediaVariant,readPrivateBuildMediaPlacementVariants,type BuildMediaVariantRecord} from "./projectMediaVariants";
import {createCloudflareR2VariantStore,createCloudflareR2PrivateObjectStore} from "./cloudflareR2ObjectStore";
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const id="asset_0123456789abcdef0123456789abcdef";
const digest=async(bytes:Uint8Array)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",Uint8Array.from(bytes).buffer)),b=>b.toString(16).padStart(2,"0")).join("");
async function fixture(){
  const original=Uint8Array.from([0,0,0,24,102,116,121,112,...new Array(100).fill(1)]);
  const bytes=Uint8Array.from([0,0,0,24,102,116,121,112,...new Array(20).fill(2)]);
  const sha256=await digest(original);
  const asset:BuildMediaAsset={id,scope,kind:"video",origin:"generated",visibility:"private",state:"ready",sha256,objectKey:buildMediaObjectKey(scope,id,sha256),mimeType:"video/mp4",byteLength:original.length,width:1280,height:720,durationMs:5035,altText:null,providerId:"gemini",modelId:"gemini-omni-1.2-flash"};
  const profileId="video-mobile-v1" as const;
  const plan=planBuildMediaOptimization(asset,scope,profileId);
  let row:BuildMediaVariantRecord|null=null;
  const objects=new Map<string,Uint8Array>();
  const ownership={getActiveProjectOwnerId:vi.fn(async()=>scope.ownerId)};
  const catalog={find:vi.fn(async()=>asset),reserve:vi.fn(async(_a:BuildMediaAsset)=>"ready" as const),commit:vi.fn(async(a:BuildMediaAsset)=>a)};
  const store={read:vi.fn(async()=>original),putIfAbsent:vi.fn(async()=>"created" as const)};
  const variants={find:vi.fn(async(_identity:string)=>row),insertIfAbsent:vi.fn(async(r:BuildMediaVariantRecord)=>row??(row=r))};
  const variantStore={read:vi.fn(async(key:string)=>objects.get(key)??null),putIfAbsent:vi.fn(async({key,bytes}:{key:string;bytes:Uint8Array})=>{if(objects.has(key))return "already-exists" as const;objects.set(key,Uint8Array.from(bytes));return "created" as const;})};
  const inspector={inspect:vi.fn(async(b:Uint8Array)=>({mimeType:"video/mp4",width:b.length===original.length?1280:852,height:b.length===original.length?720:480,durationMs:b.length===original.length?5035:4958,hasAudio:true,videoCodec:"h264",audioCodec:"aac"}))};
  const candidate={variantIdentity:plan.variantIdentity,sourceSha256:sha256,profileId,providerId:"cloudflare",mimeType:"video/mp4",bytes,sha256:await digest(bytes)};
  const input={actorUserId:scope.ownerId,buildProjectId:scope.buildProjectId,ownership,catalog,store,assetId:id,profileId,variants,variantStore,inspector,candidate};
  return {input,objects,original,asset};
}
describe("private derivative persistence",()=>{
  it("commits after verified immutable storage and reuses the same bytes",async()=>{const f=await fixture();const r=await commitPrivateBuildMediaVariant(f.input);expect(r).toMatchObject({width:852,height:480,durationMs:4958,sourceSha256:f.asset.sha256});expect(f.input.variantStore.read.mock.invocationCallOrder[0]).toBeLessThan(f.input.variants.insertIfAbsent.mock.invocationCallOrder[0]!);expect(await commitPrivateBuildMediaVariant(f.input)).toEqual(r);expect(f.input.variantStore.putIfAbsent).toHaveBeenCalledTimes(1);expect(f.input.store.putIfAbsent).not.toHaveBeenCalled();expect(f.input.catalog.commit).not.toHaveBeenCalled();expect((await readPrivateBuildMediaVariant(f.input))?.bytes).toEqual(f.input.candidate.bytes);});
  it("rejects another owner before catalog or network",async()=>{const f=await fixture();await expect(commitPrivateBuildMediaVariant({...f.input,actorUserId:"owner_other"})).rejects.toThrow("BUILD_MEDIA_ACCESS_DENIED");expect(f.input.catalog.find).not.toHaveBeenCalled();expect(f.input.variantStore.putIfAbsent).not.toHaveBeenCalled();});
  it("rejects mismatched source digest and output tampering",async()=>{const f=await fixture();for(const candidate of [{...f.input.candidate,sourceSha256:"a".repeat(64)},{...f.input.candidate,sha256:"b".repeat(64)}])await expect(commitPrivateBuildMediaVariant({...f.input,candidate})).rejects.toThrow("BUILD_MEDIA_VARIANT_CANDIDATE_INVALID");expect(f.input.variantStore.putIfAbsent).not.toHaveBeenCalled();});
  it("rejects larger, truncated, invalid geometry and unexpected audio outputs before writes",async()=>{const f=await fixture();const base={mimeType:"video/mp4",width:852,height:480,durationMs:4958,hasAudio:true,videoCodec:"h264",audioCodec:"aac"};for(const metadata of [{...base,width:1280},{...base,durationMs:4000},{...base,hasAudio:false},{...base,videoCodec:"vp9"}]){f.input.inspector.inspect.mockResolvedValueOnce(metadata);await expect(commitPrivateBuildMediaVariant(f.input)).rejects.toThrow("BUILD_MEDIA_VARIANT_METADATA_INVALID");}const larger=Uint8Array.from(f.original);await expect(commitPrivateBuildMediaVariant({...f.input,candidate:{...f.input.candidate,bytes:larger,sha256:await digest(larger)}})).rejects.toThrow("BUILD_MEDIA_VARIANT_CANDIDATE_INVALID");expect(f.input.variantStore.putIfAbsent).not.toHaveBeenCalled();});
  it("does not replace a winning profile with different bytes",async()=>{const f=await fixture();await commitPrivateBuildMediaVariant(f.input);const bytes=Uint8Array.from(f.input.candidate.bytes);bytes[8]=9;await expect(commitPrivateBuildMediaVariant({...f.input,candidate:{...f.input.candidate,bytes,sha256:await digest(bytes)}})).rejects.toThrow("BUILD_MEDIA_VARIANT_IMMUTABLE_CONFLICT");expect(f.input.variantStore.putIfAbsent).toHaveBeenCalledTimes(1);});
  it("fails closed when R2 bytes are missing or corrupt",async()=>{const f=await fixture();const r=await commitPrivateBuildMediaVariant(f.input);f.objects.set(r.objectKey,Uint8Array.of(1));await expect(readPrivateBuildMediaVariant(f.input)).rejects.toThrow("BUILD_MEDIA_VARIANT_OBJECT_INTEGRITY");});
  it("keeps variant and original object-store namespaces separate",async()=>{const f=await fixture();const config={accountId:"a".repeat(32),bucket:"media-test",accessKeyId:"B".repeat(32),secretAccessKey:"C".repeat(64)};const fetchImpl=vi.fn(async()=>new Response(null,{status:200})) as typeof fetch;const variant=createCloudflareR2VariantStore(config,{fetchImpl});const original=createCloudflareR2PrivateObjectStore(config,{fetchImpl});const key=f.input.candidate.variantIdentity+"/"+f.input.candidate.sha256;await expect(variant.read(f.asset.objectKey)).rejects.toThrow("BUILD_MEDIA_R2_KEY_INVALID");await expect(original.read(key)).rejects.toThrow("BUILD_MEDIA_R2_KEY_INVALID");expect(fetchImpl).not.toHaveBeenCalled();await expect(variant.putIfAbsent({key,bytes:f.input.candidate.bytes,mimeType:"video/mp4",sha256:f.input.candidate.sha256})).resolves.toBe("created");expect(fetchImpl).toHaveBeenCalledTimes(1);});
});

describe("cache-only placement preparation",()=>{
  it("does not write or return a partial bundle on cache miss",async()=>{const f=await fixture();expect(await readPrivateBuildMediaPlacementVariants({...f.input,usage:"video-inline"})).toBeNull();expect(f.input.variantStore.putIfAbsent).not.toHaveBeenCalled();expect(f.input.variants.insertIfAbsent).not.toHaveBeenCalled();expect(f.input.store.read).not.toHaveBeenCalled();});
  it("returns the exact verified muted video and poster for background placement",async()=>{
    const f=await fixture();const make=async(profileId:"video-background-mobile-v1"|"video-poster-v1",bytes:Uint8Array,mimeType:string)=>{const p=planBuildMediaOptimization(f.asset,scope,profileId);const sha256=await digest(bytes);const row:BuildMediaVariantRecord={identity:p.variantIdentity,sourceAssetId:id,ownerId:scope.ownerId,buildProjectId:scope.buildProjectId,sourceSha256:f.asset.sha256,profileId,providerId:"cloudflare",objectKey:p.variantIdentity+"/"+sha256,sha256,mimeType,byteLength:bytes.length,width:852,height:480,durationMs:mimeType==="video/mp4"?4958:null,hasAudio:false};f.objects.set(row.objectKey,bytes);return row;};
    const video=await make("video-background-mobile-v1",f.input.candidate.bytes,"video/mp4"),poster=await make("video-poster-v1",Uint8Array.of(255,216,255,217),"image/jpeg");
    f.input.variants.find.mockImplementation(async(identity:string)=>[video,poster].find(row=>row.identity===identity)??null);
    const bundle=await readPrivateBuildMediaPlacementVariants({...f.input,usage:"video-background"});expect(bundle?.map(item=>item.variant.profileId)).toEqual([video.profileId,poster.profileId]);expect(f.input.variantStore.putIfAbsent).not.toHaveBeenCalled();
  });
  it("checks scope before lookup",async()=>{const f=await fixture();await expect(readPrivateBuildMediaPlacementVariants({...f.input,actorUserId:"owner_other",usage:"video-background"})).rejects.toThrow("BUILD_MEDIA_ACCESS_DENIED");expect(f.input.variants.find).not.toHaveBeenCalled();});
});

async function optimizationFixture(){
  const f=await fixture();const reserved=new Set<string>();
  const claims={reserve:vi.fn(async(c:{identity:string})=>{if(reserved.has(c.identity))return false;reserved.add(c.identity);return true;}),settle:vi.fn(async(_id:string,_state:"ready"|"uncertain")=>{})};
  const provider={optimize:vi.fn(async()=>f.input.candidate)};
  const authorizeOptimization=vi.fn(async()=>{});
  return {...f,input:{...f.input,claims,provider,authorizeOptimization}};
}
describe("cache-first optimization with durable spend fence",()=>{
  it("reserves once, commits independently verified bytes, and reuses on repeat",async()=>{
    const f=await optimizationFixture();const first=await ensurePrivateBuildMediaVariant(f.input);expect(first).toMatchObject({state:"ready",reused:false});
    expect(await ensurePrivateBuildMediaVariant(f.input)).toMatchObject({state:"ready",reused:true});
    expect(f.input.provider.optimize).toHaveBeenCalledTimes(1);expect(f.input.claims.reserve).toHaveBeenCalledTimes(1);
    expect(f.input.claims.reserve.mock.invocationCallOrder[0]).toBeLessThan(f.input.provider.optimize.mock.invocationCallOrder[0]!);
  });
  it("does not reserve or dispatch for cached variant",async()=>{const f=await optimizationFixture();await commitPrivateBuildMediaVariant(f.input);expect(await ensurePrivateBuildMediaVariant(f.input)).toMatchObject({state:"ready",reused:true});expect(f.input.claims.reserve).not.toHaveBeenCalled();expect(f.input.provider.optimize).not.toHaveBeenCalled();});
  it("concurrent calls dispatch only once",async()=>{const f=await optimizationFixture();let release!:()=>void;const gate=new Promise<void>(r=>{release=r});let started!:()=>void;const start=new Promise<void>(r=>{started=r});f.input.provider.optimize.mockImplementationOnce(async()=>{started();await gate;return f.input.candidate;});const first=ensurePrivateBuildMediaVariant(f.input);await start;expect(await ensurePrivateBuildMediaVariant(f.input)).toEqual({state:"reserved_or_blocked"});release();await first;expect(f.input.provider.optimize).toHaveBeenCalledTimes(1);});
  it("keeps an uncertain reservation and does not automatically retry",async()=>{const f=await optimizationFixture();f.input.provider.optimize.mockRejectedValueOnce(Error("timeout"));await expect(ensurePrivateBuildMediaVariant(f.input)).rejects.toThrow("timeout");expect(f.input.claims.settle).toHaveBeenCalledWith(f.input.candidate.variantIdentity,"uncertain");expect(await ensurePrivateBuildMediaVariant(f.input)).toEqual({state:"reserved_or_blocked"});expect(f.input.provider.optimize).toHaveBeenCalledTimes(1);});
  it("fails before provider or reservation on wrong owner or revoked access",async()=>{const f=await optimizationFixture();await expect(ensurePrivateBuildMediaVariant({...f.input,actorUserId:"other"})).rejects.toThrow("BUILD_MEDIA_ACCESS_DENIED");f.input.authorizeOptimization.mockRejectedValueOnce(Error("revoked"));await expect(ensurePrivateBuildMediaVariant(f.input)).rejects.toThrow("revoked");expect(f.input.claims.reserve).not.toHaveBeenCalled();expect(f.input.provider.optimize).not.toHaveBeenCalled();});
  it("does not persist when entitlement is revoked during provider execution",async()=>{const f=await optimizationFixture();f.input.provider.optimize.mockImplementationOnce(async()=>{f.input.authorizeOptimization.mockRejectedValueOnce(Error("revoked"));return f.input.candidate});await expect(ensurePrivateBuildMediaVariant(f.input)).rejects.toThrow("revoked");expect(f.input.variantStore.putIfAbsent).not.toHaveBeenCalled();expect(f.input.claims.settle).toHaveBeenCalledWith(f.input.candidate.variantIdentity,"uncertain");});
  it("does not dispatch when spend limit or reservation conflict denies claim",async()=>{const f=await optimizationFixture();f.input.claims.reserve.mockResolvedValueOnce(false);expect(await ensurePrivateBuildMediaVariant(f.input)).toEqual({state:"reserved_or_blocked"});expect(f.input.provider.optimize).not.toHaveBeenCalled();});
});

it("does not reserve or write storage when the trusted local original codec fails",async()=>{
  const f=await optimizationFixture();
  const original=Uint8Array.from([137,80,78,71,13,10,26,10,...new Array(100).fill(0)]);
  const sha256=await digest(original);
  const source:BuildMediaAsset={...f.asset,kind:"image",origin:"uploaded",mimeType:"image/png",width:9151,height:7259,durationMs:null,providerId:null,modelId:null,sha256,objectKey:buildMediaObjectKey(scope,id,sha256),byteLength:original.length};
  f.input.catalog.find.mockResolvedValue(source);f.input.store.read.mockResolvedValue(original);
  const provider={optimize:vi.fn(async()=>{throw Error("LOCAL_CODEC_FAILED");})};
  await expect(ensurePrivateBuildMediaVariant({...f.input,profileId:"image-thumb-v1",localOriginal:true,provider})).rejects.toThrow("LOCAL_CODEC_FAILED");
  expect(provider.optimize).toHaveBeenCalledTimes(1);expect(f.input.claims.reserve).not.toHaveBeenCalled();expect(f.input.variantStore.putIfAbsent).not.toHaveBeenCalled();
});
