import { ZOEBUILD_MEDIA_LIMITS } from "./zoebuildResourcePolicy";
import { describe, expect, it } from "vitest";
import {
  assertBuildMediaJobTransition,
  assertSameBuildMediaScope,
  buildMediaAssetHandle,
  buildMediaObjectKey,
  listEligibleBuildMediaProviders,
  parseBuildMediaAsset,
  parseBuildMediaGenerationRequest,
} from "./mediaGeneration";

const scope = { ownerId: "user_12345678", buildProjectId: "cm3project12345678" };
const assetId = "asset_123456789";
const sha = "a".repeat(64);
const base = {
  idempotencyKey: "generation_123456789", kind: "image", mode: "draft",
  instruction: "A clear UI illustration of a forest", referenceAssetIds: [],
};
const image = {
  id: assetId, scope, kind: "image", origin: "generated", visibility: "private", state: "ready",
  sha256: sha, objectKey: buildMediaObjectKey(scope, assetId, sha),
  mimeType: "image/webp", byteLength: 14850, width: 1024, height: 768,
  durationMs: null, altText: "Forest illustration", providerId: "sample-provider", modelId: "model/fast",
};
const capabilities = [
  { providerId: "image-service", modelId: "image/fast", kinds: ["image"] as const, modes: ["draft"] as const, acceptsReferenceAssets: false, asynchronous: false },
  { providerId: "video-service", modelId: "video/alpha", kinds: ["video"] as const, modes: ["draft", "final"] as const, acceptsReferenceAssets: true, asynchronous: true },
  { providerId: "image-service", modelId: "image/edit", kinds: ["image"] as const, modes: ["draft", "final"] as const, acceptsReferenceAssets: true, asynchronous: true },
];
const availability = [
  { providerId: "image-service", modelId: "image/fast", configured: true, measuredP95Ms: 1200 },
  { providerId: "video-service", modelId: "video/alpha", configured: false },
  { providerId: "image-service", modelId: "image/edit", configured: true, measuredP95Ms: 800 },
];

describe("project-owned AI media boundary", () => {
  it("accepts arbitrary application-focused instructions without categorizing them", () => {
    expect(parseBuildMediaGenerationRequest({ ...base, instruction: "  Illustrate a chess game without a website  " }, scope).instruction).toBe("Illustrate a chess game without a website");
  });
  it("rejects empty or oversized prompts and unknown executable fields", () => {
    expect(() => parseBuildMediaGenerationRequest({ ...base, instruction: " " }, scope)).toThrow();
    expect(() => parseBuildMediaGenerationRequest({ ...base, instruction: "a".repeat(8001) }, scope)).toThrow();
    expect(() => parseBuildMediaGenerationRequest({ ...base, apiKey: "unsafe" }, scope)).toThrow();
  });
  it("rejects cross-project and forged-owner asset use", () => {
    expect(() => assertSameBuildMediaScope(scope, { ...scope, buildProjectId: "other-project1" })).toThrow();
    expect(() => parseBuildMediaAsset({ ...image, scope: { ...scope, ownerId: "another_user" } }, scope)).toThrow();
  });
  it("uses server-derived scope and refuses spoofed request scope", () => {
    expect(parseBuildMediaGenerationRequest(base, scope).scope).toEqual(scope);
    expect(() => parseBuildMediaGenerationRequest({ ...base, scope: { ...scope, ownerId: "another_user" } }, scope)).toThrow();
  });
  it("rejects references outside bounded unique asset IDs", () => {
    expect(() => parseBuildMediaGenerationRequest({ ...base, referenceAssetIds: Array(5).fill(assetId) }, scope)).toThrow();
    expect(() => parseBuildMediaGenerationRequest({ ...base, referenceAssetIds: [assetId, assetId] }, scope)).toThrow();
    expect(() => parseBuildMediaGenerationRequest({ ...base, referenceAssetIds: ["../etc/passwd"] }, scope)).toThrow();
  });
  it("produces immutable owner/project-scoped storage keys", () => {
    expect(buildMediaObjectKey(scope, assetId, sha)).toContain(scope.buildProjectId);
    expect(() => buildMediaObjectKey(scope, "../private", sha)).toThrow();
    expect(() => buildMediaObjectKey(scope, assetId, "invalid")).toThrow();
    expect(buildMediaAssetHandle(assetId)).toBe(`zoebuild:asset:${assetId}`);
  });
  it("validates ready private images with provenance", () => {
    expect(parseBuildMediaAsset(image, scope).mimeType).toBe("image/webp");
    expect(() => parseBuildMediaAsset({ ...image, state: "running" }, scope)).toThrow();
    expect(() => parseBuildMediaAsset({ ...image, objectKey: "project-media/another/data" }, scope)).toThrow();
  });
  it("rejects unverified MIME and inconsistent image metadata", () => {
    expect(() => parseBuildMediaAsset({ ...image, mimeType: "image/svg+xml" }, scope)).toThrow();
    expect(() => parseBuildMediaAsset({ ...image, durationMs: 100 }, scope)).toThrow();
    expect(() => parseBuildMediaAsset({ ...image, width: null }, scope)).toThrow();
    expect(() => parseBuildMediaAsset({ ...image, byteLength: 10000000000 }, scope)).toThrow();
  });
  it("accepts bounded video with duration and rejects missing duration", () => {
    const video = { ...image, kind: "video", mimeType: "video/mp4", width: null, height: null, durationMs: 5000, altText: null };
    expect(parseBuildMediaAsset(video, scope).durationMs).toBe(5000);
    expect(() => parseBuildMediaAsset({ ...video, durationMs: null }, scope)).toThrow();
  });
  it("enforces generated-versus-uploaded provenance consistency", () => {
    expect(() => parseBuildMediaAsset({ ...image, providerId: null }, scope)).toThrow();
    expect(() => parseBuildMediaAsset({ ...image, origin: "uploaded" }, scope)).toThrow();
    expect(parseBuildMediaAsset({ ...image, origin: "uploaded", providerId: null, modelId: null }, scope).origin).toBe("uploaded");
  });
  it("enforces job ordering without forcing immediate completion", () => {
    expect(() => assertBuildMediaJobTransition("queued", "running")).not.toThrow();
    expect(() => assertBuildMediaJobTransition("running", "verifying")).not.toThrow();
    expect(() => assertBuildMediaJobTransition("verifying", "ready")).not.toThrow();
    expect(() => assertBuildMediaJobTransition("queued", "ready")).toThrow();
    expect(() => assertBuildMediaJobTransition("ready", "running")).toThrow();
  });
  it("filters only server-confirmed configured models by media capability", () => {
    const found = listEligibleBuildMediaProviders({ request: { kind: "image", mode: "draft", referenceAssetIds: [] }, capabilities, availability });
    expect(found.map(x => x.modelId)).toEqual(["image/edit", "image/fast"]);
    expect(listEligibleBuildMediaProviders({ request: { kind: "video", mode: "final", referenceAssetIds: [] }, capabilities, availability })).toEqual([]);
  });
  it("uses real reference-asset capability, not application keywords", () => {
    const found = listEligibleBuildMediaProviders({ request: { kind: "image", mode: "draft", referenceAssetIds: [assetId] }, capabilities, availability });
    expect(found.map(x => x.modelId)).toEqual(["image/edit"]);
  });
  it("rejects duplicate and untrusted provider metadata", () => {
    expect(() => listEligibleBuildMediaProviders({ request: { kind: "image", mode: "draft", referenceAssetIds: [] }, capabilities: [...capabilities, capabilities[0]], availability })).toThrow();
    expect(() => listEligibleBuildMediaProviders({ request: { kind: "image", mode: "draft", referenceAssetIds: [] }, capabilities, availability: [...availability, availability[0]] })).toThrow();
    expect(() => listEligibleBuildMediaProviders({ request: { kind: "image", mode: "draft", referenceAssetIds: [] }, capabilities, availability: [{ providerId: "image-service", modelId: "image/fast", configured: true, measuredP95Ms: -3 }] })).toThrow();
  });
});

it("separates download-only stored files from AI media generation",()=>{
  const file={...image,kind:"file",origin:"uploaded",mimeType:"application/pdf",originalFileName:"Report.pdf",width:null,height:null,durationMs:null,altText:null,providerId:null,modelId:null};
  expect(parseBuildMediaAsset(file,scope)).toEqual(file);
  for(const change of [{visibility:"public"},{originalFileName:"../Report.pdf"},{originalFileName:"Report.xlsx"},{originalFileName:undefined},{width:1,height:1},{origin:"generated",providerId:"provider-test",modelId:"model"},{mimeType:"text/html"}])expect(()=>parseBuildMediaAsset({...file,...change},scope)).toThrow();
  expect(()=>parseBuildMediaGenerationRequest({...base,kind:"file"},scope)).toThrow();
});

it("stores owner-uploaded long and subsecond videos without applying the generation duration policy",()=>{
  const video={...image,kind:"video",origin:"uploaded",mimeType:"video/mp4",originalFileName:"recording.mp4",width:1280,height:720,altText:null,providerId:null,modelId:null};
  for(const durationMs of [1,999,11001,60000,900000,2147483647])expect(parseBuildMediaAsset({...video,durationMs},scope).durationMs).toBe(durationMs);
  for(const durationMs of [0,-1,1.5,Infinity,2147483648])expect(()=>parseBuildMediaAsset({...video,durationMs},scope)).toThrow();
  const generated={...image,kind:"video",mimeType:"video/mp4",durationMs:900000};
  expect(()=>parseBuildMediaAsset(generated,scope)).toThrow();
});

it("retains quota-sized uploaded file and video metadata without widening generated media",()=>{
 const byteLength=80*1024**3;
 const file={...image,kind:"file",origin:"uploaded",mimeType:"application/pdf",originalFileName:"Report.pdf",width:null,height:null,durationMs:null,altText:null,providerId:null,modelId:null,byteLength};
 expect(parseBuildMediaAsset(file,scope).byteLength).toBe(byteLength);
 const video={...file,kind:"video",mimeType:"video/mp4",originalFileName:"clip.mp4",width:1280,height:720,durationMs:900000};
 expect(parseBuildMediaAsset(video,scope).byteLength).toBe(byteLength);
 expect(()=>parseBuildMediaAsset({...image,kind:"video",mimeType:"video/mp4",durationMs:5000,byteLength},scope)).toThrow();
 expect(()=>parseBuildMediaAsset({...file,byteLength:Number.MAX_SAFE_INTEGER+1},scope)).toThrow();
});

it("separates private uploaded raster byte length from generated and public image limits",()=>{
 const large={...image,origin:"uploaded",providerId:null,modelId:null,byteLength:ZOEBUILD_MEDIA_LIMITS.restrictedImageBytes+1};
 expect(parseBuildMediaAsset(large,scope).byteLength).toBe(large.byteLength);
 expect(()=>parseBuildMediaAsset({...large,visibility:"public"},scope)).toThrow();
 expect(()=>parseBuildMediaAsset({...large,mimeType:"image/avif"},scope)).toThrow();
 expect(()=>parseBuildMediaAsset({...image,byteLength:large.byteLength},scope)).toThrow();
 const boundary=ZOEBUILD_MEDIA_LIMITS.restrictedImageBytes;
 for(const row of [image,{...large,visibility:"public"},{...large,mimeType:"image/avif"}]) {
  expect(parseBuildMediaAsset({...row,byteLength:boundary},scope).byteLength).toBe(boundary);
  expect(()=>parseBuildMediaAsset({...row,byteLength:boundary+1},scope)).toThrow("BUILD_MEDIA_SIZE_INVALID");
 }
});
