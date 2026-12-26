import {createHash} from "node:crypto";
import {describe,it,expect,vi} from "vitest";
import sharp from "sharp";
vi.mock("server-only",()=>({}));
import {readEditorMediaThumbnail} from "./editorMediaThumbnail";
import {buildMediaOptimizationProfile,ZOEBUILD_MEDIA_LIMITS} from "@zoeskoul/build-application";

const sha=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
describe("canonical bounded editor media derivatives",()=>{
  it("resizes verified originals without changing their bytes and caches only within project scope",async()=>{
    const bytes=await sharp({create:{width:1200,height:800,channels:3,background:"#447799"}}).png().toBuffer();
    const readVerified=vi.fn(async()=>bytes);const input={ownerId:"owner_test",buildProjectId:"project_test",sha256:sha(bytes),byteLength:bytes.length,mimeType:"image/png",readVerified};
    const original=sha(bytes);const [first,second]=await Promise.all([readEditorMediaThumbnail(input),readEditorMediaThumbnail(input)]);
    expect(first.equals(second)).toBe(true);expect(readVerified).toHaveBeenCalledTimes(1);
    expect(await readEditorMediaThumbnail(input)).toEqual(first);expect(readVerified).toHaveBeenCalledTimes(1);
    const profile=buildMediaOptimizationProfile("image-thumb-v1");if(!("maxEdge" in profile))throw Error();
    const info=await sharp(first).metadata();expect(info.format).toBe("webp");expect(info.width).toBe(profile.maxEdge);expect(info.height).toBeLessThanOrEqual(profile.maxEdge);expect(first.length).toBeLessThanOrEqual(ZOEBUILD_MEDIA_LIMITS.thumbnailOutputBytes);expect(sha(bytes)).toBe(original);
    await readEditorMediaThumbnail({...input,buildProjectId:"other_project"});expect(readVerified).toHaveBeenCalledTimes(2);
  });
  it("reuses an authorized persistent derivative before decoding the original",async()=>{
    const thumbnail=await sharp({create:{width:32,height:24,channels:3,background:"#447799"}}).webp().toBuffer();
    const readExisting=vi.fn(async()=>thumbnail),readVerified=vi.fn();
    const input={ownerId:"owner_test",buildProjectId:"persistent_test",sha256:"b".repeat(64),byteLength:ZOEBUILD_MEDIA_LIMITS.optimizationBytes+1,mimeType:"image/jpeg",readExisting,readVerified};
    expect(await readEditorMediaThumbnail(input)).toEqual(thumbnail);
    expect(readExisting).toHaveBeenCalledTimes(1);expect(readVerified).not.toHaveBeenCalled();
    expect(await readEditorMediaThumbnail(input)).toEqual(thumbnail);expect(readExisting).toHaveBeenCalledTimes(1);
  });
  it("rejects unsupported or oversized input before reading the original",async()=>{
    const readVerified=vi.fn();const input={ownerId:"owner_test",buildProjectId:"reject_test",sha256:"a".repeat(64),byteLength:3,mimeType:"application/pdf",readVerified};
    await expect(readEditorMediaThumbnail(input)).rejects.toMatchObject({status:404});
    await expect(readEditorMediaThumbnail({...input,mimeType:"image/png",byteLength:ZOEBUILD_MEDIA_LIMITS.optimizationBytes+1})).rejects.toMatchObject({status:404});
    expect(readVerified).not.toHaveBeenCalled();
  });
  it("never returns unsupported original bytes as a thumbnail",async()=>{
    const bytes=Buffer.from("not an image");
    await expect(readEditorMediaThumbnail({ownerId:"owner_test",buildProjectId:"invalid_project",sha256:sha(bytes),byteLength:bytes.length,mimeType:"image/png",readVerified:async()=>bytes})).rejects.toMatchObject({status:404});
  });
});

it("backs off failed reads across remounts and never logs storage details",async()=>{
 const log=vi.spyOn(console,"warn").mockImplementation(()=>{});
 const readVerified=vi.fn(async()=>{throw Error("secret storage path");});
 const input={ownerId:"owner_test",buildProjectId:"failure",sha256:"a".repeat(64),mimeType:"image/png",byteLength:5,readVerified};
 vi.useFakeTimers();
 try{
  await Promise.allSettled([readEditorMediaThumbnail(input),readEditorMediaThumbnail(input)]);
  await expect(readEditorMediaThumbnail(input)).rejects.toMatchObject({status:503});
  expect(readVerified).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(8001);
  await expect(readEditorMediaThumbnail(input)).rejects.toThrow();
  expect(readVerified).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
 }finally{vi.useRealTimers();log.mockRestore();}
});
