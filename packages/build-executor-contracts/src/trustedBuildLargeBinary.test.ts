import {createHash} from "node:crypto";
import {describe,it,expect} from "vitest";
import {BUILD_EXECUTOR_BINARY_LIMITS,hasValidBoundedBase64Syntax,parseTrustedBuildJobRequest} from "./index";

const base = {protocolVersion:1,operation:"production-build",buildProjectId:"project-test",sourceVersion:1,
  stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[{path:"package.json",content:"{}"},{path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'"}]};
function binary(size:number,path="public/large.png") {
  const bytes=Buffer.alloc(size,7);
  return {path,encoding:"base64",mimeType:"image/png",sizeBytes:size,
    data:bytes.toString("base64"),checksum:`sha256:${createHash("sha256").update(bytes).digest("hex")}`};
}
describe("large binary transport retains existing admission boundaries",()=>{
  it("parses the full existing 5 MiB per-file budget without recursive regex",()=>{
    const file=binary(BUILD_EXECUTOR_BINARY_LIMITS.fileBytes);
    expect(parseTrustedBuildJobRequest({...base,binaryFiles:[file]})).toEqual({...base,binaryFiles:[file]});
  });
  it("rejects malformed multi-megabyte base64 and an incorrect declared length",()=>{
    const file=binary(BUILD_EXECUTOR_BINARY_LIMITS.fileBytes);
    for(const invalid of [{...file,data:"!"+file.data.slice(1)}, {...file,data:file.data.slice(0,-2)+"\n="}, {...file,sizeBytes:file.sizeBytes-1}])
      expect(()=>parseTrustedBuildJobRequest({...base,binaryFiles:[invalid]})).toThrow();
  });
  it("preserves empty and padded syntax while rejecting invalid characters and misplaced padding",()=>{
    for(const value of ["","YQ==","YWI=","YWJj"])expect(hasValidBoundedBase64Syntax(value)).toBe(true);
    for(const value of ["A===","==AA","YQ=\n","YWJj\n","YW-J","AAAA===="])expect(hasValidBoundedBase64Syntax(value)).toBe(false);
  });
  it("does not expand the aggregate, per-file, or existing MP4 transport admission",()=>{
    expect(()=>parseTrustedBuildJobRequest({...base,binaryFiles:[binary(3*1024*1024),binary(3*1024*1024,"public/other.png")]})).toThrow();
    expect(()=>parseTrustedBuildJobRequest({...base,binaryFiles:[binary(BUILD_EXECUTOR_BINARY_LIMITS.fileBytes+1)]})).toThrow();
    expect(()=>parseTrustedBuildJobRequest({...base,binaryFiles:[{...binary(4,"public/video.mp4"),mimeType:"video/mp4"}]})).toThrow();
  });
});
