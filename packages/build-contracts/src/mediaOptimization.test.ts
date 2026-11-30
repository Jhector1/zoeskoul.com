import {describe,it,expect} from "vitest";
import {buildMediaObjectKey,type BuildMediaAsset} from "./mediaGeneration";
import {planBuildMediaOptimization,buildMediaOptimizationProfile} from "./mediaOptimization";
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const id="asset_0123456789abcdef0123456789abcdef",sha256="a".repeat(64);
const video:BuildMediaAsset={id,scope,kind:"video",origin:"generated",visibility:"private",state:"ready",sha256,objectKey:buildMediaObjectKey(scope,id,sha256),mimeType:"video/mp4",byteLength:7285084,width:1280,height:720,durationMs:5035,altText:null,providerId:"gemini",modelId:"gemini-omni-1.2-flash"};
describe("media optimization profiles",()=>{
  it("makes stable scope-local identities and scales without crop",()=>{const p=planBuildMediaOptimization(video,scope,"video-background-mobile-v1");expect([p.width,p.height]).toEqual([852,480]);expect(p.variantIdentity).toContain(`${scope.ownerId}/${scope.buildProjectId}/${id}/${sha256}/video-background-mobile-v1`);expect(planBuildMediaOptimization(video,scope,"video-desktop-v1").variantIdentity).not.toBe(p.variantIdentity);});
  it("handles portrait and does not upscale",()=>{const p=planBuildMediaOptimization({...video,width:720,height:1280},scope,"video-mobile-v1");expect([p.width,p.height]).toEqual([480,852]);const small=planBuildMediaOptimization({...video,width:320,height:180},scope,"video-desktop-v1");expect([small.width,small.height]).toEqual([320,180]);});
  it("rejects cross-owner, public or wrong-kind assets",()=>{expect(()=>planBuildMediaOptimization(video,{...scope,ownerId:"another_owner"},"video-mobile-v1")).toThrow();expect(()=>planBuildMediaOptimization({...video,visibility:"public"},scope,"video-mobile-v1")).toThrow();expect(()=>planBuildMediaOptimization(video,scope,"image-hero-v1")).toThrow();});
  it("rejects arbitrary profiles, prototype keys, oversized sources and long videos",()=>{for(const p of ["custom","__proto__","constructor"])expect(()=>buildMediaOptimizationProfile(p)).toThrow();expect(()=>planBuildMediaOptimization({...video,byteLength:21*1024*1024},scope,"video-mobile-v1")).toThrow();expect(()=>planBuildMediaOptimization({...video,durationMs:12000},scope,"video-mobile-v1")).toThrow();});
  it("bounds tall images without distorting their aspect ratio",()=>{const p=planBuildMediaOptimization({...video,kind:"image",mimeType:"image/png",durationMs:null,width:1000,height:2000},scope,"image-card-v1");expect([p.width,p.height]).toEqual([400,800]);});
  it("preserves separate audio profiles",()=>{expect(buildMediaOptimizationProfile("video-mobile-v1")).toMatchObject({audio:true});expect(buildMediaOptimizationProfile("video-background-mobile-v1")).toMatchObject({audio:false});});
});
