import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES, parseDetachedTanstackBuildRequest, decodeDetachedWorkerFrame, encodeDetachedWorkerFrame,
  parseTrustedBuildJobRequest, requiresDetachedWorkerTransport, splitDetachedTanstackBuildRequest,
  type ProductionBuildJobRequestV1, type BuildExecutorBinaryFile } from "./index";

const base: ProductionBuildJobRequestV1 = {protocolVersion:1,operation:"production-build",buildProjectId:"project-worker",
  sourceVersion:60,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",
  files:[{path:"package.json",content:"{}"},{path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'"}]};
function fixture(size:number, path:string, mimeType:BuildExecutorBinaryFile["mimeType"],fill:number) {
  const bytes=Buffer.alloc(size,fill);
  return {bytes,file:{path,mimeType,sizeBytes:size,encoding:"base64" as const,data:bytes.toString("base64"),
    checksum:`sha256:${createHash("sha256").update(bytes).digest("hex")}`}};
}
const small=fixture(3,"public/clip.mp4","video/mp4",1);
const split=()=>splitDetachedTanstackBuildRequest({...base,binaryFiles:[small.file]});

describe("bounded detached Worker request framing",()=>{
  it("fits the measured 7,374,154-byte inventory under the canonical HTTP limit",()=>{
    const files=[fixture(2_592_859,"public/desktop.mp4","video/mp4",1),fixture(1_377_301,"public/mobile.mp4","video/mp4",2),
      fixture(165_094,"public/poster.jpg","image/jpeg",3),fixture(145_084,"public/card.webp","image/webp",4),
      fixture(1_000_000,"public/a.png","image/png",5),fixture(1_000_000,"public/b.png","image/png",6),fixture(1_093_816,"public/c.png","image/png",7)];
    const source={...base,binaryFiles:files.map(f=>f.file)};
    expect(requiresDetachedWorkerTransport(source)).toBe(true);
    expect(()=>parseTrustedBuildJobRequest(source)).toThrow();
    const {request}=splitDetachedTanstackBuildRequest(source);
    const frame=encodeDetachedWorkerFrame(request,files.map(f=>f.bytes));
    expect(frame.byteLength).toBeLessThan(BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES);
    const decoded=decodeDetachedWorkerFrame(frame);
    expect(decoded.request).toEqual(request);
    expect(decoded.binary.reduce((sum,b)=>sum+b.byteLength,0)).toBe(7_374_154);
    expect(decoded.binary.every((b,i)=>Buffer.from(b).equals(files[i]!.bytes))).toBe(true);
  });
  it("rejects truncated, appended, oversized and malformed frames",()=>{
    const frame=encodeDetachedWorkerFrame(split().request,[small.bytes]);
    for(const invalid of [frame.slice(0,3),frame.slice(0,-1),Buffer.concat([frame,Buffer.from([0])]),
      new Uint8Array(BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES+1),Uint8Array.of(255,255,255,255,0),Uint8Array.of(0,0,0,1,255)])
      expect(()=>decodeDetachedWorkerFrame(invalid)).toThrow();
    expect(()=>encodeDetachedWorkerFrame(split().request,[])).toThrow();
    expect(()=>encodeDetachedWorkerFrame(split().request,[Buffer.alloc(4)])).toThrow();
  });
  it("keeps inline-compatible image requests in the original lane",()=>{
    const image=fixture(3,"public/a.png","image/png",2);
    expect(requiresDetachedWorkerTransport({...base,binaryFiles:[image.file]})).toBe(false);
    expect(requiresDetachedWorkerTransport(base)).toBe(false);
  });
  it("rejects a raw frame when metadata escaping would exceed the canonical HTTP boundary",()=>{
    // NUL characters occupy one decoded byte but six bytes in JSON.
    const content="\u0000".repeat(3.5*1024*1024);
    const bytes=new Uint8Array(16*1024*1024);
    const request=parseDetachedTanstackBuildRequest({...split().request,
      files:[...base.files,...Array.from({length:4},(_,i)=>({path:`src/large${i}.ts`,content}))],
      binaryManifest:[{...split().request.binaryManifest[0]!,sizeBytes:bytes.byteLength}]});
    expect(()=>encodeDetachedWorkerFrame(request,[bytes])).toThrow(/HTTP limit/);
  });
});
