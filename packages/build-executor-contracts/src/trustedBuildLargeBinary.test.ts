import {createHash} from "node:crypto";
import {describe,it,expect} from "vitest";
import {BUILD_EXECUTOR_BINARY_LIMITS,DETACHED_TANSTACK_BINARY_LIMITS,hasValidBoundedBase64Syntax,parseDetachedTanstackBuildRequest,parseTrustedBuildJobRequest} from "./index";

const base = {protocolVersion:1,operation:"production-build",buildProjectId:"project-test",sourceVersion:1,
  stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[{path:"package.json",content:"{}"},{path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'"}]};
function binary(size:number,path="public/large.png") {
  const bytes=Buffer.alloc(size,7);
  return {path,encoding:"base64",mimeType:"image/png",sizeBytes:size,
    data:bytes.toString("base64"),checksum:`sha256:${createHash("sha256").update(bytes).digest("hex")}`};
}
describe("large binary transport follows the canonical ZoeBuild workspace budget",()=>{
  it("accepts media above the previous 5 MiB per-file gate",()=>{
    const file=binary(12 * 1024 * 1024);
    expect(parseTrustedBuildJobRequest({...base,binaryFiles:[file]})).toEqual({...base,binaryFiles:[file]});
  });
  it("rejects malformed multi-megabyte base64 and an incorrect declared length",()=>{
    const file=binary(12 * 1024 * 1024);
    for(const invalid of [{...file,data:"!"+file.data.slice(1)}, {...file,data:file.data.slice(0,-2)+"\n="}, {...file,sizeBytes:file.sizeBytes-1}])
      expect(()=>parseTrustedBuildJobRequest({...base,binaryFiles:[invalid]})).toThrow();
  });
  it("preserves empty and padded syntax while rejecting invalid characters and misplaced padding",()=>{
    for(const value of ["","YQ==","YWI=","YWJj"])expect(hasValidBoundedBase64Syntax(value)).toBe(true);
    for(const value of ["A===","==AA","YQ=\n","YWJj\n","YW-J","AAAA===="])expect(hasValidBoundedBase64Syntax(value)).toBe(false);
  });
  it("rejects metadata above canonical aggregate and per-file budgets and preserves MIME admission",()=>{
    const manifest = (sizeBytes:number,path:string) => ({path,mimeType:"image/png",sizeBytes,checksum:`sha256:${"a".repeat(64)}`});
    expect(()=>parseDetachedTanstackBuildRequest({...base,transport:"detached-media-v1",binaryManifest:[
      manifest(40*1024*1024,"public/a.png"),manifest(25*1024*1024,"public/b.png"),
    ]})).toThrow();
    expect(()=>parseTrustedBuildJobRequest({...base,binaryFiles:[{...binary(4),sizeBytes:BUILD_EXECUTOR_BINARY_LIMITS.fileBytes+1}]})).toThrow();
    expect(()=>parseTrustedBuildJobRequest({...base,binaryFiles:[{...binary(4,"public/video.mp4"),mimeType:"video/mp4"}]})).toThrow();
    expect(DETACHED_TANSTACK_BINARY_LIMITS.totalBytes).toBe(64*1024*1024);
  });
});
