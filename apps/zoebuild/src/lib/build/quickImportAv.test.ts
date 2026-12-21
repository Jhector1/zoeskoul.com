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
});
