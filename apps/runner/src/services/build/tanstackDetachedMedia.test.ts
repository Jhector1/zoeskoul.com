import {createHash} from "node:crypto";
import {describe,it,expect,vi} from "vitest";
import {splitDetachedTanstackBuildRequest,type ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
import {resolvedDetachedManifest,resolveDetachedTanstackBuildSource,isResolvedDetachedTanstackSource,reuseDetachedTanstackLeaseMedia} from "./tanstackDetachedMedia.js";
import {normalizeWorkspaceEntries} from "../workspace/workspacePolicy.js";
const bytes=Buffer.alloc(2_592_859,19);
const source:ProductionBuildJobRequestV1={protocolVersion:1,operation:"production-build",buildProjectId:"project-test",sourceVersion:60,
  stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[{path:"package.json",content:"{}"},{path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'"}],
  binaryFiles:[{path:"public/videos/desktop.mp4",encoding:"base64",mimeType:"video/mp4",sizeBytes:bytes.length,
    checksum:`sha256:${createHash("sha256").update(bytes).digest("hex")}`,data:bytes.toString("base64")}]};
const request=splitDetachedTanstackBuildRequest(source).request;
describe("Runner detached media resolver",()=>{
  it("reconstructs exact existing workspace entries with a scoped authorized reader",async()=>{
    const read=vi.fn(async()=>bytes);
    const resolved=await resolveDetachedTanstackBuildSource(request,read);
    expect(resolved).toEqual(source);
    expect(isResolvedDetachedTanstackSource(resolved)).toBe(true);
    expect(isResolvedDetachedTanstackSource({...resolved})).toBe(false);
    expect(resolvedDetachedManifest({...resolved})).toBeUndefined();
    const manifest=resolvedDetachedManifest(resolved)!;
    expect(manifest).toEqual(request);
    expect(Object.isFrozen(manifest)).toBe(true);
    expect(Object.isFrozen(manifest.binaryManifest[0])).toBe(true);
    expect(Object.isFrozen(manifest.files[0])).toBe(true);
    expect(Object.isFrozen(resolved)).toBe(true);
    expect(Object.isFrozen(resolved.files)).toBe(true);
    expect(Object.isFrozen(resolved.files[0])).toBe(true);
    expect(Object.isFrozen(resolved.binaryFiles)).toBe(true);
    expect(Object.isFrozen(resolved.binaryFiles?.[0])).toBe(true);
    expect(read).toHaveBeenCalledExactlyOnceWith(request,request.binaryManifest[0]);
    const normalized=normalizeWorkspaceEntries([...resolved.files,...(resolved.binaryFiles??[])],{dropRunnerManaged:true});
    const video=normalized.find(file=>file.path==="public/videos/desktop.mp4");
    if (!video || video.kind !== "file" || video.storage !== "binary") {
      throw new Error("Expected a normalized binary video file.");
    }
    expect(video.mimeType).toBe("video/mp4");
    expect(video.bytes.byteLength).toBe(bytes.byteLength);
    // Avoid recursive partial-object matching over millions of Buffer indices.
    // Native equality checks every byte without building a giant assertion diff.
    expect(video.bytes.equals(bytes)).toBe(true);
  });
  it("hashes and encodes only the admitted byte view, not adjacent frame bytes",async()=>{
    const backing = new Uint8Array(bytes.length+16).fill(255);
    backing.set(bytes,8);
    const view = backing.subarray(8,8+bytes.length);
    const resolved = await resolveDetachedTanstackBuildSource(request,async()=>view);
    expect(resolved.binaryFiles?.[0]?.data).toBe(bytes.toString("base64"));
    backing.fill(0);
    expect(resolved.binaryFiles?.[0]?.data).toBe(bytes.toString("base64"));
  });
  it("preserves exact data for a shared backing store",async()=>{
    const view = new Uint8Array(new SharedArrayBuffer(bytes.length));
    view.set(bytes);
    const resolved = await resolveDetachedTanstackBuildSource(request,async()=>view);
    expect(resolved.binaryFiles?.[0]?.data).toBe(bytes.toString("base64"));
  });
  it("rejects wrong bytes, wrong size and failed authorization without fallback",async()=>{
    await expect(resolveDetachedTanstackBuildSource(request,async()=>Buffer.alloc(bytes.length,20))).rejects.toThrow("checksum mismatch");
    await expect(resolveDetachedTanstackBuildSource(request,async()=>Buffer.alloc(1))).rejects.toThrow("length mismatch");
    await expect(resolveDetachedTanstackBuildSource(request,async()=>{throw Error("not authorized");})).rejects.toThrow("not authorized");
  });
  it("validates the entire manifest before resolving any binary",async()=>{
    const read=vi.fn(async()=>bytes);
    await expect(resolveDetachedTanstackBuildSource({...request,binaryManifest:[...request.binaryManifest,{...request.binaryManifest[0],path:"../invalid.mp4"}]},read)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });
});

describe("detached media reuse from the canonical prior lease",()=>{
  it("reconstructs the next exact manifest from prior verified bytes without a remote read",async()=>{
    const reused=await reuseDetachedTanstackLeaseMedia({...request,sourceVersion:61},source);
    expect(reused?.sourceVersion).toBe(61);
    expect(reused?.binaryFiles?.[0]?.data === source.binaryFiles?.[0]?.data).toBe(true);
    expect(isResolvedDetachedTanstackSource(reused!)).toBe(true);
  });
  it("never reuses missing, changed, foreign or non-increasing source descriptors",async()=>{
    const next={...request,sourceVersion:61};
    expect(await reuseDetachedTanstackLeaseMedia(next,{...source,buildProjectId:"foreign"})).toBeNull();
    expect(await reuseDetachedTanstackLeaseMedia(request,source)).toBeNull();
    expect(await reuseDetachedTanstackLeaseMedia(next,{...source,binaryFiles:[]})).toBeNull();
    expect(await reuseDetachedTanstackLeaseMedia({...next,binaryManifest:[{...next.binaryManifest[0]!,checksum:`sha256:${"a".repeat(64)}`}]},source)).toBeNull();
  });
  it("rejects corrupt matching prior bytes instead of falling back to a remote read",async()=>{
    const corrupt={...source,binaryFiles:[{...source.binaryFiles![0]!,data:Buffer.alloc(bytes.length,20).toString("base64")}]};
    await expect(reuseDetachedTanstackLeaseMedia({...request,sourceVersion:61},corrupt)).rejects.toThrow("checksum mismatch");
  });
});
