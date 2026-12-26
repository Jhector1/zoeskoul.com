import {verifyStaticMediaReplacement,verifyManagedReplacement} from "./zoeTanstackWorkerCandidate";
import {createHash} from "node:crypto";
import {afterEach,describe,expect,it,vi} from "vitest";
import {createRegisteredDetachedProductionBuildJob,REGISTERED_FULLSTACK_MANIFEST,sealProjectDependencies} from "@zoeskoul/build-preparation";
import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
import type {BuildProjectSpecification} from "@zoeskoul/build-application";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {prepareDetachedSavedPreviewRevision} from "./prepareDetachedSavedPreviewRevision";
import {stripVerifiedManagedBinaryWorkspace} from "./managedBinaryWorkspace";
import {assertBuildWorkspaceShape,parseBuildWorkspaceMutation} from "./buildWorkspaceMutation";
import type {ManagedBinaryRevision} from "./managedBinaryRevision";
vi.mock("server-only",()=>({}));
const scope={ownerId:"owner_test_1234",buildProjectId:"project_test_1234"};
const sourceVersion=4;
const secret="tanstack-test-approved-secret-0123456789abcdef";
const specification:BuildProjectSpecification={version:1,name:"Test",projectType:"fullstack-app",targets:["web"],requirements:{backend:true,database:false,auth:false,storage:false,payments:false,email:false,commerce:false},pages:["Home"],stackId:"tanstack-start-v1",deployment:{preference:"managed-runtime"}};
const bytes=Buffer.from("immutable binary fixture");
const sha256=createHash("sha256").update(bytes).digest("hex");
const assetId="asset_test_123456";
const objectKey=`project-media/${scope.ownerId}/${scope.buildProjectId}/${assetId}/${sha256}`;
const ref={...scope,nodeId:"image-node",path:"public/hero.png",assetId,objectKey,sha256,mimeType:"image/png",byteLength:bytes.length};
const revision:ManagedBinaryRevision={...scope,sourceVersion,bindings:[ref]};
const binary={encoding:"base64" as const,mimeType:"image/png",data:bytes.toString("base64"),sizeBytes:bytes.length,checksum:`sha256:${sha256}`};
const file=(id:string,name:string,content:string,parentId:string|null=null)=>({id,name,kind:"file" as const,parentId,content,createdAt:1,updatedAt:1});
async function fixture(){
  vi.stubEnv("ZOEBUILD_DEPENDENCY_APPROVAL_SECRET",secret);
  const lock="lockfileVersion: '9.0'\n";
  const approval=sealProjectDependencies({projectId:scope.buildProjectId,packageJson:REGISTERED_FULLSTACK_MANIFEST,lockfile:lock,secret});
  const workspace:WorkspaceStateV2={version:2,language:"web",leftPct:30,entryFileId:"entry",activeFileId:"image-node",openTabs:["image-node","entry"],expanded:["public"],stdin:"",nodes:[
    file("package","package.json",REGISTERED_FULLSTACK_MANIFEST),file("lock","pnpm-lock.yaml",lock),file("approval","zoebuild-dependency-approval.json",approval),file("entry","index.tsx","export const value=1"),
    {id:"public",kind:"folder",name:"public",parentId:null,createdAt:1,updatedAt:1},
    {...file("image-node","hero.png","","public"),binary},
  ]};
  const snapshot=await stripVerifiedManagedBinaryWorkspace({scope,sourceVersion,revision,workspace});
  const record={kind:"managed" as const,revision,snapshot};
  const readObject=vi.fn(async(key:string)=>key===objectKey?Uint8Array.from(bytes):null);
  return {workspace,record,readObject,input:{scope,sourceVersion,specification,record,readObject}};
}
afterEach(()=>vi.unstubAllEnvs());
describe("managed preview reference preparation",()=>{
  it("emits the exact hydrated manifest with zero R2 reads and lazy verified delivery",async()=>{
    const f=await fixture();
    const prepared=prepareDetachedSavedPreviewRevision(f.input);
    const previous=createRegisteredDetachedProductionBuildJob({buildProjectId:scope.buildProjectId,sourceVersion,specification,workspace:f.workspace});
    expect(prepared.request).toEqual(previous.request);
    expect(f.readObject).not.toHaveBeenCalled();
    expect(JSON.stringify(prepared.request)).not.toContain(objectKey);
    expect(JSON.stringify(prepared.request)).not.toContain(binary.data);
    expect(Buffer.from(await prepared.readBinary(ref.path)).equals(bytes)).toBe(true);
    expect(f.readObject).toHaveBeenCalledExactlyOnceWith(objectKey);
    await expect(prepared.readBinary("public/other.png")).rejects.toThrow("PREVIEW_BINARY_NOT_FOUND");
    expect(f.readObject).toHaveBeenCalledTimes(1);
  });
  it("does not accept an unscoped, wrong-version or mismatched snapshot",async()=>{
    const f=await fixture();
    expect(()=>prepareDetachedSavedPreviewRevision({...f.input,scope:{...scope,ownerId:"other_owner_1234"}})).toThrow();
    expect(()=>prepareDetachedSavedPreviewRevision({...f.input,sourceVersion:sourceVersion+1})).toThrow();
    const forged={...f.record,snapshot:{...f.record.snapshot,workspace:{...f.record.snapshot.workspace,nodes:f.record.snapshot.workspace.nodes.map(n=>n.id===ref.nodeId?{...n,name:"other.png"}:n)}}};
    expect(()=>prepareDetachedSavedPreviewRevision({...f.input,record:forged})).toThrow();
    expect(f.readObject).not.toHaveBeenCalled();
  });
  it("rejects corrupt R2 bytes at delivery, not as successful source",async()=>{
    const f=await fixture();
    const prepared=prepareDetachedSavedPreviewRevision({...f.input,readObject:async()=>new Uint8Array(bytes.length)});
    await expect(prepared.readBinary(ref.path)).rejects.toThrow("MANAGED_BINARY_OBJECT_INTEGRITY_FAILURE");
  });
  it("preserves legacy inline source and verifies its digest before delivery",async()=>{
    const f=await fixture();
    const prepared=prepareDetachedSavedPreviewRevision({...f.input,record:{kind:"legacy",workspace:f.workspace}});
    expect(prepared.request.binaryManifest).toEqual([{path:ref.path,mimeType:ref.mimeType,sizeBytes:bytes.length,checksum:binary.checksum}]);
    expect(Buffer.from(await prepared.readBinary(ref.path)).equals(bytes)).toBe(true);
    expect(f.readObject).not.toHaveBeenCalled();
  });
  it("applies canonical combined byte budget and never accepts missing bytes in a normal save",async()=>{
    const f=await fixture();
    const workspace=f.record.snapshot.workspace;
    expect(()=>parseBuildWorkspaceMutation(workspace)).toThrow();
    const reference={mimeType:"image/png",sizeBytes:bytes.length,checksum:binary.checksum};
    expect(()=>assertBuildWorkspaceShape(workspace,new Map([[ref.nodeId,reference]]))).not.toThrow();
    expect(()=>assertBuildWorkspaceShape(workspace,new Map([[ref.nodeId,{...reference,sizeBytes:ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes}]]))).toThrow();
    expect(()=>assertBuildWorkspaceShape(workspace,new Map([[ref.nodeId,{...reference,mimeType:"image/jpeg"}]]))).toThrow();
    expect(()=>assertBuildWorkspaceShape({...workspace,entryFileId:ref.nodeId},new Map([[ref.nodeId,reference]]))).toThrow();
    expect(()=>assertBuildWorkspaceShape(workspace,new Map([[ref.nodeId,reference],["foreign",reference]]))).toThrow();
    expect(f.readObject).not.toHaveBeenCalled();
  });
  it("rejects tampered lock and invalid imported JSON before any R2 read",async()=>{
    const f=await fixture();
    const mutate=(nodes:WorkspaceStateV2["nodes"])=>({...f.record,snapshot:{...f.record.snapshot,workspace:{...f.record.snapshot.workspace,nodes}}});
    const changed=f.record.snapshot.workspace.nodes.map(n=>n.kind==="file"&&n.id==="lock"?{...n,content:n.content+"tampered"}:n);
    expect(()=>prepareDetachedSavedPreviewRevision({...f.input,record:mutate(changed)})).toThrow();
    const invalid=[...f.record.snapshot.workspace.nodes.map(n=>n.kind==="file"&&n.id==="entry"?{...n,content:"import settings from './settings.json'; export default settings"}:n),file("settings","settings.json","<svg/>")];
    expect(()=>prepareDetachedSavedPreviewRevision({...f.input,record:mutate(invalid)})).toThrow("Invalid JSON module");
    expect(f.readObject).not.toHaveBeenCalled();
  });
});

it("proves only verified public binary changes and refuses unrelated source edits",async()=>{
 const {workspace}=await fixture();
 workspace.nodes.push({id:"src",kind:"folder",name:"src",parentId:null,createdAt:1,updatedAt:1},
   {id:"routes",kind:"folder",name:"routes",parentId:"src",createdAt:1,updatedAt:1},
   file("health","api.health.ts",'export const GET=()=>Response.json({ok:false},{status:406})',"routes"));
 const next=structuredClone(workspace);
 const node=next.nodes.find(n=>n.id===ref.nodeId);
 if(node?.kind!=="file"||!node.binary)throw Error("fixture");
 const {default:sharp}=await import("sharp");
 const data=await sharp({create:{width:384,height:384,channels:3,background:"#29486f"}}).png().toBuffer();
 const digest=createHash("sha256").update(data).digest("hex");
 node.binary={...node.binary,data:data.toString("base64"),sizeBytes:data.length,checksum:"sha256:"+digest};
 const asset={...ref,sha256:digest,objectKey:objectKey.replace(sha256,digest),byteLength:data.length};
 const params={ownerId:scope.ownerId,workspace,next,sourceVersion,specification,buildProjectId:scope.buildProjectId,verified:[{nodeId:node.id,asset}]};
 expect(verifyStaticMediaReplacement(params)).toEqual({kind:"media-only",runtimeVerification:"not-run"});
 const {healthHttpEvidence}=await import("@zoeskoul/build-executor-contracts");
 const rejected=vi.fn(async()=>({state:"not-run",reason:"runner-runtime-unverified",verificationId:"id",sourceVersion,
   snapshotSha256:sha256,artifactSha256:digest,capacitySource:null,browser:"not-run",
   runtimeSmoke:{artifactSha256:digest,state:"failed",stage:"health",healthDiagnostic:"HEALTH_ENDPOINT_STATUS",healthHttp:healthHttpEvidence(406,"application/json",null)}} as const));
 // The journal projects manual and assistant commands onto the same input.
 for(const actor of ["manual","assistant"]){
   const command={...params,actor};
   expect(await verifyManagedReplacement(command,rejected)).toEqual({kind:"media-only",runtimeVerification:"not-run"});
 }
 expect(rejected).not.toHaveBeenCalled();
 if(process.env.ZOEBUILD_MEASURE_EDITOR==="1"){
   const {renderCanonicalRasterVariant}=await import("./canonicalRasterVariant");
   const {buildMediaOptimizationProfile,ZOEBUILD_MEDIA_LIMITS}=await import("@zoeskoul/build-application");
   const profile=buildMediaOptimizationProfile("image-card-v1");
   if(!("maxEdge" in profile))throw Error("fixture");
   const samples=[];
   for(let i=0;i<6;i++){
     const start=performance.now();
     const output=await renderCanonicalRasterVariant({bytes:data,mimeType:"image/png",maxPixels:ZOEBUILD_MEDIA_LIMITS.rasterProcessingPixels,
       width:profile.maxEdge,height:profile.maxEdge,quality:profile.quality});
     const optimized=performance.now();
     const proved=verifyStaticMediaReplacement(params);
     samples.push({codec:optimized-start,proof:performance.now()-optimized});
     expect(proved).toEqual({kind:"media-only",runtimeVerification:"not-run"});expect(output.length).toBeGreaterThan(0);
   }
   console.log("STATIC_REPLACEMENT_MEASURE",JSON.stringify({bytes:data.length,samples}));
 }
 expect(verifyStaticMediaReplacement({...params,ownerId:"wrong_owner"})).toBe(false);
 expect(verifyStaticMediaReplacement({...params,verified:[]})).toBe(false);
 const entry=next.nodes.find(n=>n.id==="entry");
 if(entry?.kind!=="file")throw Error("fixture");
 entry.content+=";export const extra=2";
 const mixed={...params,claimedOperation:"media-only"};
 expect(await verifyManagedReplacement(mixed,rejected)).toMatchObject({kind:"runtime",verification:{state:"not-run",runtimeSmoke:{healthHttp:{status:406}}}});
 expect(rejected).toHaveBeenCalledOnce();
 expect(verifyStaticMediaReplacement(params)).toBe(false);
});

it.each([["mp4","video/mp4"],["mp3","audio/mpeg"],["woff2","font/woff2"]] as const)("preserves the admitted %s URL and rejects malformed replacement bytes",async(ext,mimeType)=>{
 const {websitePassiveAssetFixtures}=await import("./websitePassiveAssetFixtures.testdata");
 const {workspace}=await fixture();
 const prior=workspace.nodes.find(n=>n.id===ref.nodeId);
 if(prior?.kind!=="file"||!prior.binary)throw Error("fixture");
 prior.name="hero."+ext;prior.binary={...prior.binary,mimeType};
 const next=structuredClone(workspace);
 const file=next.nodes.find(n=>n.id===ref.nodeId);
 if(file?.kind!=="file"||!file.binary)throw Error("fixture");
 const run=(data:Buffer)=>{
   const digest=createHash("sha256").update(data).digest("hex");
   file.binary={encoding:"base64",data:data.toString("base64"),sizeBytes:data.length,mimeType,checksum:"sha256:"+digest};
   const asset={...ref,path:"public/"+prior.name,mimeType,sha256:digest,byteLength:data.length,objectKey:objectKey.replace(sha256,digest)};
   return verifyStaticMediaReplacement({...scope,workspace,next,sourceVersion,specification,verified:[{nodeId:file.id,asset}]});
 };
 const sample=ext==="woff2"?Buffer.from(websitePassiveAssetFixtures.woff2,"base64"):Buffer.from(ext==="mp4"?"0000ftypisom0000":"ID3---signature");
 expect(run(sample)).toEqual({kind:"media-only",runtimeVerification:"not-run"});
 expect(()=>run(Buffer.alloc(48))).toThrow("MANAGED_BINARY_INTEGRITY");
});

it("advances a claimed replacement through the worker without dispatching the unrelated 406 health probe",async()=>{
 const {workspace}=await fixture();
 workspace.nodes.push({id:"src",kind:"folder",name:"src",parentId:null,createdAt:1,updatedAt:1},
   {id:"routes",kind:"folder",name:"routes",parentId:"src",createdAt:1,updatedAt:1},
   file("health","api.health.ts",'export const GET=()=>Response.json({ok:false},{status:406})',"routes"));
 const next=structuredClone(workspace),node=next.nodes.find(n=>n.id===ref.nodeId);
 if(node?.kind!=="file"||!node.binary)throw Error("fixture");
 const {default:sharp}=await import("sharp");
 const png=await sharp({create:{width:384,height:384,channels:3,background:"#29486f"}}).png().toBuffer();
 const digest=createHash("sha256").update(png).digest("hex");
 node.binary={...node.binary,data:png.toString("base64"),sizeBytes:png.length,checksum:"sha256:"+digest};
 const asset={...ref,sha256:digest,objectKey:objectKey.replace(sha256,digest),byteLength:png.length};
 const lock={check:vi.fn(),close:vi.fn()};
 const save=vi.fn(async()=>({sourceVersion:sourceVersion+1})),writer=vi.fn(()=>({saveOwnedBuildProjectSource:save}));
 const terminalFailure=vi.fn();
 const worker=await import("./zoeTanstackWorkerCandidate");
 const {healthHttpEvidence}=await import("@zoeskoul/build-executor-contracts");
 const dispatch=vi.spyOn(worker,"verifyTanstackWorkerEditCandidate").mockResolvedValue({state:"not-run",reason:"runner-runtime-unverified",verificationId:"id",sourceVersion,
   snapshotSha256:sha256,artifactSha256:digest,capacitySource:null,browser:"not-run",
   runtimeSmoke:{artifactSha256:digest,state:"failed",stage:"health",healthDiagnostic:"HEALTH_ENDPOINT_STATUS",healthHttp:healthHttpEvidence(406,"application/json",null)}});
 vi.doMock("@zoeskoul/platform-server/prisma",()=>({prisma:{
   buildRun:{findMany:async()=>[{id:"run",buildProjectId:scope.buildProjectId,buildProject:{codeProject:{ownerId:scope.ownerId}}}],count:async()=>0},
   buildProject:{findFirst:async()=>({specification})}}}));
 vi.doMock("@zoeskoul/db/zoe-generation-ownership",()=>({acquireZoeGenerationOwnership:async()=>lock}));
 vi.doMock("./managedImageReplacementServer",()=>({prepareOwnedManagedImageReplacement:async()=>({before:workspace,workspace:next,verifiedVariants:[{nodeId:node.id,asset}],promotion:{}})}));
 vi.doMock("./saveBuildProjectSource",()=>({createPrismaBuildProjectSourceWriter:writer}));
 vi.doMock("./managedImageReplacementJournal",()=>({claimOwnedImageReplacement:async()=>({record:{baseVersion:sourceVersion,verificationId:"id"}}),
   assertImageReplacementAdmission:vi.fn(),assertImageReplacementExecution:vi.fn(),failOwnedImageReplacement:terminalFailure}));
 try{
   const {advanceDueManagedImageReplacements:advance}=await import("./advanceManagedImageReplacement");
   const samples=[];
   const rounds=process.env.ZOEBUILD_MEASURE_EDITOR==="1"?6:1;
   for(let i=0;i<rounds;i++){
     const start=performance.now();await advance();samples.push(performance.now()-start);
   }
   if(rounds>1)console.log("WORKER_REPLACEMENT_MS",JSON.stringify(samples));
   expect(dispatch).not.toHaveBeenCalled();expect(terminalFailure).not.toHaveBeenCalled();
   expect(writer).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({imageReplacement:expect.objectContaining({verificationScope:"media-only"})}));
   expect(save).toHaveBeenCalledTimes(rounds);
   const entry=next.nodes.find(n=>n.id==="entry");
   if(entry?.kind!=="file")throw Error("fixture");
   entry.content+=";export const changed=true";
   await advance();
   expect(dispatch).toHaveBeenCalledOnce();expect(terminalFailure).toHaveBeenCalledOnce();expect(save).toHaveBeenCalledTimes(rounds);
   expect(lock.close).toHaveBeenCalledTimes(rounds+1);
 }finally{
   dispatch.mockRestore();
   for(const name of ["@zoeskoul/platform-server/prisma","@zoeskoul/db/zoe-generation-ownership","./managedImageReplacementServer","./saveBuildProjectSource","./managedImageReplacementJournal"])vi.doUnmock(name);
 }
});
