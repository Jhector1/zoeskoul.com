import {describe,expect,it} from "vitest";
import {parseZoeMediaPreviewReference,isZoeMediaPreviewPath,hasSavedZoeMediaPreviewReference,hasUnpublishedZoeMediaReferences} from "./zoeMediaPreviewReference";
const prefix="__zoebuild_media/v1/asset_"+"a".repeat(32)+"/";
const digest="b".repeat(64);
const path=prefix+"video-mobile-v1/"+digest+".mp4";
const workspace=(content:string,binary?:object)=>({nodes:[{kind:"file",content,binary}]});
describe("stable preview media references",()=>{
  it("binds exact asset, profile, hash and extension",()=>{
    expect(parseZoeMediaPreviewReference(path)).toEqual({assetId:"asset_"+"a".repeat(32),profileId:"video-mobile-v1",sha256:digest,path});
    expect(parseZoeMediaPreviewReference(prefix+"video-poster-v1/"+digest+".jpg")).not.toBeNull();
    expect(parseZoeMediaPreviewReference(prefix+"image-card-v1/"+digest+".webp")).not.toBeNull();
  });
  it.each([path+"?x=1",path+"\n",path.replace(".mp4",".jpg"),path.replace("v1/asset","v2/asset"),path.replace("video-mobile-v1","unknown"),path.replace("asset_","../asset_"),path.replace(digest,digest.toUpperCase())])("rejects malformed paths: %s",value=>expect(parseZoeMediaPreviewReference(value)).toBeNull());
  it("requires an exact quoted reference in committed text, never binary or prefix match",()=>{
    const ref=parseZoeMediaPreviewReference(path)!;
    expect(hasSavedZoeMediaPreviewReference(workspace(`const media=import.meta.env.BASE_URL + "${path}"`),ref)).toBe(true);
    expect(hasSavedZoeMediaPreviewReference(workspace(`"${path}x"`),ref)).toBe(false);
    expect(hasSavedZoeMediaPreviewReference(workspace(`"${path}"`,{}),ref)).toBe(false);
    expect(hasSavedZoeMediaPreviewReference(undefined,ref)).toBe(false);
  });
  it("reserves the namespace and blocks unresolved publication references",()=>{
    expect(isZoeMediaPreviewPath(path)).toBe(true);
    expect(isZoeMediaPreviewPath("__zoebuild_media/bad")).toBe(true);
    expect(isZoeMediaPreviewPath("images/a.png")).toBe(false);
    expect(hasUnpublishedZoeMediaReferences(workspace(path))).toBe(true);
    expect(hasUnpublishedZoeMediaReferences(workspace("normal source"))).toBe(false);
  });
});

import {rewriteZoeNativeMediaLiterals} from "./zoeNativeMediaLiterals";
import {nativePlacementRelativePath} from "./zoeMediaPreviewReference";
it("preserves root-relative and relative image, video and poster literals through native placement",()=>{
 const invalid=():never=>{throw Error("INVALID_REFERENCE");};
 for(const suffix of ["image-hero-v1/"+digest+".webp","video-mobile-v1/"+digest+".mp4","video-poster-v1/"+digest+".jpg"]){
  const path=prefix+suffix,ref=parseZoeMediaPreviewReference(path)!;
  for(const q of ['"',"'","`"]){for(const slash of ["","/"]){
   const source=q+slash+path+q;
   expect(rewriteZoeNativeMediaLiterals(source,nativePlacementRelativePath,invalid)).toBe(q+slash+nativePlacementRelativePath(ref)+q);
   expect(hasSavedZoeMediaPreviewReference(workspace(source),ref)).toBe(true);
  }}
  expect(parseZoeMediaPreviewReference("/"+path)).toBeNull();
  for(const bad of ['"//'+path+'"','"https://invalid.example/'+path+'"','"/'+path+'?a=1"','// '+path])expect(()=>rewriteZoeNativeMediaLiterals(bad,nativePlacementRelativePath,invalid)).toThrow("INVALID_REFERENCE");
 }
});
