import {describe,it,expect} from "vitest";
import {createHash} from "node:crypto";
import JSZip from "jszip";
import {NATIVE_AV_MIME_BY_EXTENSION,detachedNativeAvMime,splitDetachedTanstackBuildRequest,parseTrustedBuildJobRequest,type ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
import {parseQuickImportZip} from "./quickImportZip";
import {stageCanonicalFullIDEImages} from "./managedBinaryStaging";
import {assertZipAvSignature} from "./quickImportAvSignature";
const scope={ownerId:"customer123",buildProjectId:"project123"};
const wav=Buffer.alloc(44);wav.write("RIFF",0);wav.write("WAVE",8);
const sha256=createHash("sha256").update(wav).digest("hex");
const file={path:"public/music.wav",mimeType:"audio/wav" as const,encoding:"base64" as const,data:wav.toString("base64"),sizeBytes:wav.length,checksum:"sha256:"+sha256};
const request:ProductionBuildJobRequestV1={protocolVersion:1,operation:"production-build",buildProjectId:scope.buildProjectId,sourceVersion:2,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[{path:"package.json",content:"{}"},{path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'"}],binaryFiles:[file]};
async function zip(path:string,bytes:Buffer){
 const z=new JSZip();
 z.file("package.json",JSON.stringify({name:"static-media",packageManager:"pnpm@10.33.0",dependencies:{"@tanstack/react-start":"1.169.4","@tanstack/react-router":"1.170.46"}}));
 z.file("src/router.tsx","export const router = {};");
 z.file("src/routes/__root.tsx","export const Route = {};");
 z.file("src/routes/index.tsx","export const Home = () => null;");
 z.file("vite.config.ts","export default {};");
 z.file(path,bytes);return z.generateAsync({type:"nodebuffer"});
}
describe("quick import native audio/video",()=>{
 it("admits each AV extension only in the detached public path contract",()=>{
  for(const [ext,mimeType] of Object.entries(NATIVE_AV_MIME_BY_EXTENSION)){
   const path="public/media/sample"+ext;
   expect(detachedNativeAvMime(path)).toBe(mimeType);
   expect(detachedNativeAvMime("src/sample"+ext)).toBeUndefined();
   expect(detachedNativeAvMime("public/.secret/sample"+ext)).toBeUndefined();
   const candidate={...request,binaryFiles:[{...file,path,mimeType}]};
   expect(splitDetachedTanstackBuildRequest(candidate).request.binaryManifest[0]?.mimeType).toBe(mimeType);
   expect(()=>parseTrustedBuildJobRequest(candidate)).toThrow();
  }
 });
 it("checks ZIP signature and public path prior to storage",async()=>{
  const parsed=await parseQuickImportZip(await zip(file.path,wav));
  const node=parsed.workspace.nodes.find(n=>n.kind==="file"&&n.name==="music.wav");
  expect(node?.kind==="file"&&node.binary?.checksum).toBe(file.checksum);
  await expect(parseQuickImportZip(await zip("src/music.wav",wav))).rejects.toThrow(/Unsupported file/);
  await expect(parseQuickImportZip(await zip(file.path,Buffer.alloc(44)))).rejects.toThrow(/Invalid audio\/video/);
  expect(()=>assertZipAvSignature(wav,"audio/mpeg")).toThrow();
 });
 it("stages ZIP-native audio and retains its exact binding on ordinary saves",async()=>{
  const parsed=await parseQuickImportZip(await zip(file.path,wav));
  const assetId="asset_"+"a".repeat(32);
  const upload=async()=>({...scope,assetId,objectKey:`project-media/${scope.ownerId}/${scope.buildProjectId}/${assetId}/${sha256}`,sha256,mimeType:file.mimeType,byteLength:wav.length});
  const first=await stageCanonicalFullIDEImages({scope,baseVersion:1,previous:{...scope,sourceVersion:1,bindings:[]},nodes:parsed.workspace.nodes,allowNativeAvImports:true,upload,journal:async()=>{}});
  expect(first.revision.bindings[0]?.path).toBe(file.path);
  const second=await stageCanonicalFullIDEImages({scope,baseVersion:2,previous:first.revision,nodes:parsed.workspace.nodes,upload:async()=>{throw Error("Unexpected re-upload");},journal:async()=>{}});
  expect(second.revision.bindings).toEqual(first.revision.bindings);
 });
 it("replaces ordinary native AV at the same node and path through the existing staging port",async()=>{
  const {workspace}=await parseQuickImportZip(await zip(file.path,wav));
  const objects=new Map<string,Uint8Array>();let writes=0,journals=0;
  const upload=async({bytes,mimeType}:{bytes:Uint8Array;mimeType:string})=>{
   const assetId="asset_"+String(++writes).padStart(32,"0");
   const sha256=createHash("sha256").update(bytes).digest("hex"),objectKey=`project-media/${scope.ownerId}/${scope.buildProjectId}/${assetId}/${sha256}`;
   objects.set(objectKey,Uint8Array.from(bytes));return {...scope,assetId,objectKey,sha256,mimeType,byteLength:bytes.length};
  };
  const journal=async()=>{journals++;};
  const first=await stageCanonicalFullIDEImages({scope,baseVersion:1,previous:{...scope,sourceVersion:1,bindings:[]},nodes:workspace.nodes,allowNativeAvImports:true,upload,journal});
  const previous=structuredClone(first.revision),updated=Buffer.from(wav);updated[40]=1;
  const nodes=workspace.nodes.map(n=>n.kind==="file"&&n.name==="music.wav"?{...n,binary:{...n.binary!,data:updated.toString("base64"),checksum:"sha256:"+createHash("sha256").update(updated).digest("hex")}}:n);
  const request={scope,baseVersion:2,previous:first.revision,nodes,upload,journal};
  // Internal preparation and other untrusted-to-introduce-AV lanes stay closed.
  await expect(stageCanonicalFullIDEImages(request)).rejects.toThrow("MANAGED_BINARY_VARIANT_REPLACEMENT_UNVERIFIED");
  expect(writes).toBe(1);expect(journals).toBe(1);
  const second=await stageCanonicalFullIDEImages({...request,allowNativeAvImports:true});
  expect(second.revision.bindings[0]).toMatchObject({nodeId:previous.bindings[0]!.nodeId,path:file.path,mimeType:file.mimeType});
  expect(second.revision.bindings[0]!.assetId).not.toBe(previous.bindings[0]!.assetId);
  expect(objects.get(previous.bindings[0]!.objectKey)).toEqual(Uint8Array.from(wav));
  expect(objects.get(second.revision.bindings[0]!.objectKey)).toEqual(Uint8Array.from(updated));
  expect(first.revision).toEqual(previous);expect(writes).toBe(2);expect(journals).toBe(2);
  const corrupt=nodes.map(n=>n.kind==="file"&&n.name==="music.wav"?{...n,binary:{...n.binary!,data:Buffer.alloc(wav.length).toString("base64")}}:n);
  await expect(stageCanonicalFullIDEImages({...request,nodes:corrupt,allowNativeAvImports:true})).rejects.toThrow("ZIP_AV_SIGNATURE_INVALID");
  expect(writes).toBe(2);expect(journals).toBe(2);
 });
});
