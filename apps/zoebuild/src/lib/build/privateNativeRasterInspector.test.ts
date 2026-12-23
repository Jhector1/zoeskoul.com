import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
import {describe,it,expect,vi} from "vitest";
vi.mock("server-only",()=>({}));
import sharp from "sharp";
import {inspectPrivateNativeRaster} from "./privateNativeRasterInspector";
import {canAdmitManagedNativeRaster} from "./managedNativeRasterPolicy";
const image=()=>sharp({create:{width:8,height:6,channels:3,background:"#234567"}});
describe("FAST15C1 native raster decoder",()=>{
  it.each(["jpeg","webp","avif"] as const)("fully decodes %s",async format=>{
    const bytes=await image().toFormat(format).toBuffer();
    await expect(inspectPrivateNativeRaster(bytes,`image/${format}`)).resolves.toEqual({mimeType:`image/${format}`,width:8,height:6});
  });
  it("rejects MIME mismatch and truncated or forged JPEG",async()=>{
    const jpeg=await image().jpeg().toBuffer();
    for(const bytes of [jpeg.subarray(0,20),Buffer.from([255,216,255,0,0])])
      await expect(inspectPrivateNativeRaster(bytes,"image/jpeg")).rejects.toThrow("MANAGED_NATIVE_RASTER_DECODE_INVALID");
    await expect(inspectPrivateNativeRaster(jpeg,"image/webp")).rejects.toThrow();
    await expect(inspectPrivateNativeRaster(jpeg,"image/avif")).rejects.toThrow();
  });
  it("rejects oversize input and dimensions",async()=>{
    await expect(inspectPrivateNativeRaster(Buffer.alloc(ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes+1),"image/jpeg")).rejects.toThrow();
    const large=await sharp({create:{width:4001,height:4000,channels:3,background:"white"}}).jpeg().toBuffer();
    await expect(inspectPrivateNativeRaster(large,"image/jpeg")).rejects.toThrow();
  });
});
describe("FAST15C1 scoped native admission",()=>{
  const scope={mimeType:"image/jpeg",scopedCatalog:true,managedHead:true,hasCatalogBinding:false,serverSelected:false};
  it("admits only native JPEG, WebP and AVIF for the scoped managed head",()=>{
    expect(canAdmitManagedNativeRaster(scope)).toBe(true);
    expect(canAdmitManagedNativeRaster({...scope,mimeType:"image/webp"})).toBe(true);
    expect(canAdmitManagedNativeRaster({...scope,mimeType:"image/avif"})).toBe(true);
    const firstSave={...scope,managedHead:false,ordinarySourceImport:true};
    expect(canAdmitManagedNativeRaster(firstSave)).toBe(true);
    expect(canAdmitManagedNativeRaster({...firstSave,mimeType:"image/webp"})).toBe(true);
    for(const change of [{scopedCatalog:false},{hasCatalogBinding:true},{serverSelected:true},{mimeType:"image/gif"},{mimeType:"video/mp4"}])
      expect(canAdmitManagedNativeRaster({...firstSave,...change})).toBe(false);
    for(const change of [{scopedCatalog:false},{managedHead:false},{hasCatalogBinding:true},{serverSelected:true},{mimeType:"video/mp4"},{mimeType:"image/gif"},{mimeType:"image/svg+xml"}])
      expect(canAdmitManagedNativeRaster({...scope,...change})).toBe(false);
  });
});
