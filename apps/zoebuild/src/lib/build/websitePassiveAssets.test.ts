import {describe,it,expect,vi} from "vitest";
vi.mock("server-only",()=>({}));
import {createHash,randomUUID} from "node:crypto";
import JSZip from "jszip";
import {WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION,websitePassiveAssetMime,parseTrustedBuildJobRequest,parseDetachedTanstackBuildRequest,splitDetachedTanstackBuildRequest,isTanstackLiveBinaryPath,type BuildExecutorBinaryFile,type ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
import {websitePassiveAssetFixtures} from "./websitePassiveAssetFixtures.testdata";
import {assertWebsitePassiveAssetStructure} from "./websitePassiveAssetStructure";
import {inspectPrivateWebsitePassiveAsset} from "./privateWebsitePassiveAssetInspector";
import {parseQuickImportZip} from "./quickImportZip";
import {stageCanonicalFullIDEImages,type PrivateStagingUpload} from "./managedBinaryStaging";
import {stripVerifiedManagedBinaryWorkspace,hydrateVerifiedManagedBinaryWorkspace} from "./managedBinaryWorkspace";
const scope={ownerId:"customer123",buildProjectId:"project123"};
const files:BuildExecutorBinaryFile[]=Object.entries(websitePassiveAssetFixtures).map(([ext,data])=>{
 const bytes=Buffer.from(data,"base64"),path="public/fixture."+ext;
 return {path,data,encoding:"base64",mimeType:websitePassiveAssetMime(path)!,sizeBytes:bytes.length,checksum:"sha256:"+createHash("sha256").update(bytes).digest("hex")};
});
const job:ProductionBuildJobRequestV1={protocolVersion:1,operation:"production-build",buildProjectId:scope.buildProjectId,sourceVersion:2,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[{path:"package.json",content:"{}"},{path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'"}],binaryFiles:files};
async function source(){
 const z=new JSZip();
 z.file("package.json",JSON.stringify({name:"website-assets",packageManager:"pnpm@10.33.0",dependencies:{"@tanstack/react-start":"1.169.4","@tanstack/react-router":"1.170.46"}}));
 z.file("src/router.tsx","export const router = {};");z.file("src/routes/__root.tsx","export const Route = {};");z.file("src/routes/index.tsx","export const Home = () => null;");z.file("vite.config.ts","export default {};");
 for(const f of files)z.file(f.path,Buffer.from(f.data,"base64"));
 return (await parseQuickImportZip(await z.generateAsync({type:"nodebuffer"}))).workspace;
}
describe("native passive website assets",()=>{
 it.each(files)("validates original $mimeType and rejects truncated and mislabeled bytes",async f=>{
  const bytes=Buffer.from(f.data,"base64");
  await expect(inspectPrivateWebsitePassiveAsset(bytes,f.mimeType)).resolves.toEqual({mimeType:f.mimeType});
  expect(()=>assertWebsitePassiveAssetStructure(bytes.subarray(0,5),f.mimeType)).toThrow("WEBSITE_PASSIVE_ASSET_INVALID");
  expect(()=>assertWebsitePassiveAssetStructure(bytes,f.mimeType==="font/woff2"?"font/woff":"font/woff2")).toThrow();
 });
 it("admits the shared registry in both transports but never hidden files or live font changes",()=>{
  expect(files.length).toBe(Object.keys(WEBSITE_PASSIVE_ASSET_MIME_BY_EXTENSION).length);
  expect(parseTrustedBuildJobRequest(job)).toMatchObject({binaryFiles:files});
  const split=splitDetachedTanstackBuildRequest(job);
  expect(parseDetachedTanstackBuildRequest(split.request)).toEqual(split.request);
  for(const file of files){
   expect(isTanstackLiveBinaryPath(file.path)).toBe(false);
   expect(()=>splitDetachedTanstackBuildRequest({...job,binaryFiles:[{...file,path:"public/.hidden/"+file.path.split("/").at(-1)}]})).toThrow();
   expect(()=>splitDetachedTanstackBuildRequest({...job,binaryFiles:[{...file,mimeType:"image/png"}]})).toThrow();
   expect(()=>parseDetachedTanstackBuildRequest({...split.request,binaryManifest:[],files:[...job.files,{path:file.path,content:""}]})).toThrow();
  }
 });
 it("preserves ZIP paths, strips all registered assets to private bindings, hydrates exact bytes and retains unchanged assets",async()=>{
  const workspace=await source(),objects=new Map<string,Uint8Array>();
  const upload=vi.fn<PrivateStagingUpload>(async({bytes,mimeType})=>{
   await inspectPrivateWebsitePassiveAsset(bytes,mimeType);
   const assetId="asset_"+randomUUID().replaceAll("-",""),sha256=createHash("sha256").update(bytes).digest("hex");
   const objectKey=`project-media/${scope.ownerId}/${scope.buildProjectId}/${assetId}/${sha256}`;objects.set(objectKey,bytes);
   return {...scope,assetId,objectKey,sha256,mimeType,byteLength:bytes.length};
  });
  const journal=vi.fn(async()=>{});
  const staged=await stageCanonicalFullIDEImages({scope,baseVersion:1,previous:{...scope,sourceVersion:1,bindings:[]},nodes:workspace.nodes,allowNativeAvImports:true,upload,journal});
  expect(staged.revision.bindings.map(b=>b.path).sort()).toEqual(files.map(f=>f.path).sort());
  expect(upload).toHaveBeenCalledTimes(files.length);expect(journal).toHaveBeenCalledTimes(files.length);
  const stored=await stripVerifiedManagedBinaryWorkspace({scope,sourceVersion:2,revision:staged.revision,workspace});
  expect(stored.workspace.nodes.some(n=>n.kind==="file"&&n.binary)).toBe(false);
  const restored=await hydrateVerifiedManagedBinaryWorkspace({scope,sourceVersion:2,revision:staged.revision,stored,readObject:async key=>objects.get(key)!});
  expect(restored).toEqual(workspace);
  const next=await stageCanonicalFullIDEImages({scope,baseVersion:2,previous:staged.revision,nodes:restored.nodes,upload,journal});
  expect(next.revision.bindings).toEqual(staged.revision.bindings);expect(upload).toHaveBeenCalledTimes(files.length);
 });
});
