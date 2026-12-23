import {describe,expect,it} from "vitest";
import type {WorkspaceStateV2,FileNode} from "@zoeskoul/learner-workspace/ide/types";
import {encodeRetainedBinarySource,parseRetainedBinarySourceEnvelope,materializeRetainedBinarySource} from "./retainedBinarySourceTransport";
const image:FileNode={id:"image_1",kind:"file",name:"hero.png",parentId:null,content:"",createdAt:1,updatedAt:1,binary:{encoding:"base64",mimeType:"image/png",sizeBytes:3,checksum:`sha256:${"a".repeat(64)}`,data:"YWJj"}};
const base:WorkspaceStateV2={version:2,language:"web",nodes:[image],openTabs:[image.id],activeFileId:image.id,entryFileId:image.id,stdin:"",expanded:[],leftPct:30};
describe("revision-scoped retained binary source transport",()=>{
 it("retains exact bytes on rename and never embeds the original",()=>{
  const next={...base,nodes:[{...image,name:"new.png"}]};
  const wire=encodeRetainedBinarySource(next,base);
  expect(wire.workspace.nodes[0]).not.toHaveProperty("binary");expect(JSON.stringify(wire)).not.toContain("YWJj");
  expect(materializeRetainedBinarySource(parseRetainedBinarySourceEnvelope({...wire})!,base)).toEqual(next);
 });
 it("leaves new, modified and unverified bytes in the canonical upload lane",()=>{
  for(const changed of [{...image,id:"new"},{...image,binary:{...image.binary!,data:"ZGVm"}},{...image,binary:{...image.binary!,checksum:undefined}}]){
   const wire=encodeRetainedBinarySource({...base,nodes:[changed]},base);expect(wire.retainedBinaries).toBeUndefined();expect(wire.workspace.nodes[0]).toEqual(changed);
  }
 });
 it("rejects duplicate references, caller-supplied storage identity and inline/reference ambiguity",()=>{
  const wire=encodeRetainedBinarySource(base,base),ref=wire.retainedBinaries![0]!;
  for(const forged of [{...wire,retainedBinaries:[ref,ref]},{...wire,retainedBinaries:[{...ref,objectKey:"private"}]},{...wire,workspace:base},{...wire,retainedBinaries:[{...ref,nodeId:"other"}]}])expect(()=>parseRetainedBinarySourceEnvelope(forged)).toThrow();
 });
 it("rejects a descriptor differing from the authoritative base",()=>{
  const wire=encodeRetainedBinarySource(base,base),ref=wire.retainedBinaries![0]!;
  const parsed=parseRetainedBinarySourceEnvelope({...wire,retainedBinaries:[{...ref,checksum:`sha256:${"b".repeat(64)}`}]})!;
  expect(()=>materializeRetainedBinarySource(parsed,base)).toThrow();
 });
});
