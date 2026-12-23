import {createHash} from "node:crypto";
import {describe,it,expect} from "vitest";
import {ZOEBUILD_PROJECT_LIMITS,parseTrustedBuildJobRequest,parseDetachedTanstackBuildRequest,splitDetachedTanstackBuildRequest,
  type BuildExecutorBinaryFile,type ProductionBuildJobRequestV1} from "./index";
const base:ProductionBuildJobRequestV1={protocolVersion:1,operation:"production-build",buildProjectId:"project-test",sourceVersion:60,
  stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[{path:"package.json",content:"{}"},{path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'"}]};
function binary(path:string,mimeType:BuildExecutorBinaryFile["mimeType"],sizeBytes:number):BuildExecutorBinaryFile {
  const bytes=Buffer.alloc(sizeBytes,7);
  return {path,mimeType,sizeBytes,encoding:"base64",data:bytes.toString("base64"),checksum:`sha256:${createHash("sha256").update(bytes).digest("hex")}`};
}
const small=binary("public/videos/test.mp4","video/mp4",17);
const envelope=()=>splitDetachedTanstackBuildRequest({...base,binaryFiles:[small]}).request;
describe("detached native TanStack transport",()=>{
  it("fits the measured seven-file candidate without enlarging inline JSON admission",()=>{
    const binaryFiles=[binary("public/assets/old1.png","image/png",1_000_000),binary("public/assets/old2.png","image/png",1_000_000),
      binary("public/assets/old3.png","image/png",1_093_816),binary("public/images/poster.jpg","image/jpeg",165_094),
      binary("public/images/card.webp","image/webp",145_084),binary("public/videos/mobile.mp4","video/mp4",1_377_301),
      binary("public/videos/desktop.mp4","video/mp4",2_592_859)];
    expect(binaryFiles.reduce((s,f)=>s+f.sizeBytes,0)).toBe(7_374_154);
    expect(()=>parseTrustedBuildJobRequest({...base,binaryFiles})).toThrow();
    const split=splitDetachedTanstackBuildRequest({...base,binaryFiles});
    expect(JSON.stringify(split.request).length).toBeLessThan(3000);
    expect(split.request.binaryManifest).toHaveLength(7);
    expect(split.binaryFiles.map(f=>f.data)).toEqual(binaryFiles.map(f=>f.data));
    expect(parseDetachedTanstackBuildRequest(JSON.parse(JSON.stringify(split.request)))).toEqual(split.request);
  });
  it("admits PDF source media and reports exact metadata failure classes",()=>{
    const pdf=binary("public/media/document.pdf","application/pdf",64);
    const split=splitDetachedTanstackBuildRequest({...base,binaryFiles:[small,pdf]});
    expect(split.request.binaryManifest[1]).toMatchObject({mimeType:"application/pdf",sizeBytes:64});
    const meta=split.request.binaryManifest[1]!;
    for(const [reason,change] of [["extension",{path:"public/doc.docx"}],["mime",{mimeType:"image/png"}],["checksum",{checksum:"bad"}],["size",{sizeBytes:0}]] as const){
      try{parseDetachedTanstackBuildRequest({...split.request,binaryManifest:[split.request.binaryManifest[0],{...meta,...change}]});throw Error("Expected rejection");}
      catch(error){expect(error).toMatchObject({mediaIssue:{descriptorIndex:2,reason}});}
    }
  });
  it("rejects inline bytes, object keys, URLs, grants and unsupported operations",()=>{
    const request=envelope(), meta=request.binaryManifest[0]!;
    for(const extra of [{data:small.data},{objectKey:"private/path"},{url:"https://example.invalid"},{grant:"fake"}])
      expect(()=>parseDetachedTanstackBuildRequest({...request,binaryManifest:[{...meta,...extra}]})).toThrow();
    for(const extra of [{binaryFiles:[]},{operation:"dependency-lock-bootstrap"},{stackId:"react-vite-v1"},{sourceVersion:0}])
      expect(()=>parseDetachedTanstackBuildRequest({...request,...extra})).toThrow();
  });
  it("rejects traversal, non-public MP4, case collision, ancestor collision and unhydrated media",()=>{
    const request=envelope(),meta=request.binaryManifest[0]!;
    for(const path of ["../x.mp4","public/../x.mp4","src/video.mp4","public/.hidden/x.mp4","public/a\\b.mp4","public/a\n.mp4"])
      expect(()=>parseDetachedTanstackBuildRequest({...request,binaryManifest:[{...meta,path}]})).toThrow();
    expect(()=>parseDetachedTanstackBuildRequest({...request,binaryManifest:[meta,{...meta,path:meta.path.toUpperCase()}]})).toThrow();
    for(const path of ["public","public/videos",meta.path,"public/empty.mp4"])
      expect(()=>parseDetachedTanstackBuildRequest({...request,files:[...request.files,{path,content:""}]})).toThrow();
  });
  it("retains per-file, aggregate, text and total workspace limits",()=>{
    const request=envelope(),meta=request.binaryManifest[0]!;
    const limits=ZOEBUILD_PROJECT_LIMITS;
    for(const sizeBytes of [0,limits.maxBinaryFileBytes+1,1.5])
      expect(()=>parseDetachedTanstackBuildRequest({...request,binaryManifest:[{...meta,sizeBytes}]})).toThrow();
    expect(()=>parseDetachedTanstackBuildRequest({...request,binaryManifest:[{...meta,sizeBytes:limits.maxWorkspaceBytes/2},{...meta,path:"public/second.mp4",sizeBytes:limits.maxWorkspaceBytes/2+1}]})).toThrow();
    expect(()=>parseDetachedTanstackBuildRequest({...request,files:[...request.files,{path:"src/file.ts",content:"a".repeat(limits.maxTextFileBytes+1)}]})).toThrow();
    expect(()=>parseDetachedTanstackBuildRequest({...request,binaryManifest:[{...meta,sizeBytes:limits.maxWorkspaceBytes}]})).toThrow(/workspace budget/);
    expect(()=>parseDetachedTanstackBuildRequest({...request,binaryManifest:[{...meta,sizeBytes:limits.maxWorkspaceBytes-1024}]})).not.toThrow();
    expect(()=>parseDetachedTanstackBuildRequest({...request,binaryManifest:[{...meta,checksum:"bad"}]})).toThrow();
  });
  it("rejects bad encoding, MIME and base64 length and never enables MP4 in the old route",()=>{
    for(const changed of [{...small,encoding:"hex"},{...small,data:"!"+small.data.slice(1)},{...small,sizeBytes:1},{...small,mimeType:"image/png"}])
      expect(()=>splitDetachedTanstackBuildRequest({...base,binaryFiles:[changed as BuildExecutorBinaryFile]})).toThrow();
    expect(()=>parseTrustedBuildJobRequest({...base,binaryFiles:[small]})).toThrow();
    expect(()=>parseTrustedBuildJobRequest(envelope())).toThrow();
  });
});
