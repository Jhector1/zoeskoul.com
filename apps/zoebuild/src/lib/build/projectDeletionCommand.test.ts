import {describe,expect,it,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
const pages=vi.hoisted(()=>vi.fn(async(_tx:unknown,_id:string)=>undefined));
vi.mock("./reactPreviewPagesProvision",()=>({requestPagesOriginRetirementInTransaction:pages}));
const fly=vi.hoisted(()=>vi.fn(async(_tx:unknown,_id:string)=>"pending"));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/db/zoe-generation-ownership",()=>({acquireZoeGenerationOwnership:async()=>{throw Error("unexpected default ownership");}}));
vi.mock("./reactPreviewFlyProvision",()=>({requestFlyOriginRetirementInTransaction:fly}));
vi.mock("./cloudflareR2MediaServer",()=>({createZoeBuildThumbnailReclamationStore:()=>{throw Error("unexpected default storage");}}));
vi.mock("../server/runnerActorKey",()=>({requireRunnerActorKey:async()=>{throw Error("unexpected default actor");}}));
vi.mock("./reactPreviewRunnerClient",()=>({drainTrustedReactProjectPreviewsAtRunner:async()=>{throw Error("unexpected default runner");}}));
import {advanceOwnedProjectDeletion,requestOwnedProjectDeletion} from "./projectDeletionCommand";
import {thumbnailKey} from "./projectThumbnailIdentity";
const input={ownerId:"owner_a",buildProjectId:"project_a",expectedTitle:"My project"};
const same=(a:any,b:any)=>JSON.stringify(Object.entries(a).sort())===JSON.stringify(Object.entries(b).sort());
function fixture(version=2){
 fly.mockClear();pages.mockClear();
 let journal:Record<string,any>|null=null;
 const code={ownerId:input.ownerId,title:input.expectedTitle,archivedAt:null as Date|null,currentVersion:version};
 const project={id:input.buildProjectId,codeProjectId:"code",status:"ready",codeProject:code,commerceStore:null,runs:[],resources:[{type:"preview_origin",provider:"zoebuild-fly-preview-v1",status:"ready",providerRef:"app",secretRef:"secret"}],deployments:[]};
 const state={removed:false,blocked:0};
 const findProject=vi.fn(async(args:any)=>state.removed||args.where.codeProject?.ownerId!==input.ownerId?null:project);
 const count=vi.fn(async()=>0);
 const tables=Object.fromEntries(["buildManagedBinaryRevision","buildManagedBinaryUploadIntent","buildArtifact","connectorProjectBinding","buildHostedPublicationOperation","buildMediaGenerationJob","buildMediaOptimizationAttempt","zoeBuildCandidateCommerceGrant"].map(name=>[name,{count}]));
 const tx={...tables,buildMediaAsset:{count:vi.fn(async()=>state.blocked)},$queryRaw:vi.fn(async()=>[]),
  buildProject:{findFirst:findProject,updateMany:vi.fn(async()=>{project.status="archived";return {count:1};})},
  codeProject:{updateMany:vi.fn(async()=>{code.archivedAt=new Date();return {count:1};}),deleteMany:vi.fn(async()=>{state.removed=true;journal=null;return {count:1};})},
  buildRun:{findFirst:vi.fn(async(args:any)=>journal&&(!args.where.meta||same(args.where.meta.equals,journal.meta))?{...journal,buildProject:project}:null),
    create:vi.fn(async(args:any)=>{journal={...args.data,completedAt:null,startedAt:null,errorCode:null};return journal;}),
    updateMany:vi.fn(async(args:any)=>{if(!journal||!same(args.where.meta.equals,journal.meta))return {count:0};Object.assign(journal,args.data);return {count:1};})}};
 const client={...tx,$transaction:async(fn:(x:typeof tx)=>Promise<unknown>)=>fn(tx)} as unknown as PrismaClient;
 const ownership=vi.fn(async(projectId:string)=>({projectId,check:async()=>{},close:async()=>{}}));
 const port={ownership,actor:async(_owner:string)=>"u:"+"a".repeat(64),drain:vi.fn(async(_args:unknown)=>({ok:true as const,drainId:"drain_fixture",stoppedCount:1})),reclaimThumbnail:vi.fn(async(_key:string)=>{})};
 return {client,tx,port,project,state,journal:()=>journal,request:()=>requestOwnedProjectDeletion(client,input,ownership),advance:()=>advanceOwnedProjectDeletion(client,input.buildProjectId,port)};
}
describe("durable project deletion",()=>{
 it("does not lock a foreign project or an unconfirmed title",async()=>{const f=fixture();expect(await requestOwnedProjectDeletion(f.client,{...input,ownerId:"foreign"},f.port.ownership)).toBe("not-found");expect(await requestOwnedProjectDeletion(f.client,{...input,expectedTitle:"wrong"},f.port.ownership)).toBe("title-mismatch");expect(f.port.ownership).not.toHaveBeenCalled();expect(f.tx.buildRun.create).not.toHaveBeenCalled();});
 it("protects retained media before archive or retirement",async()=>{const f=fixture();f.state.blocked=1;await expect(f.request()).rejects.toMatchObject({code:"BUILD_DELETE_EXTERNAL_RESOURCES"});expect(f.tx.codeProject.updateMany).not.toHaveBeenCalled();expect(fly).not.toHaveBeenCalled();});
 it("persists one request, waits for Fly, retries the same drain and finishes without a browser",async()=>{const f=fixture();expect(await f.request()).toBe("pending");expect(await f.request()).toBe("pending");expect(f.tx.buildRun.create).toHaveBeenCalledTimes(1);expect(fly).toHaveBeenCalledTimes(1);expect(pages).toHaveBeenCalledTimes(1);expect(await f.advance()).toBe("retiring");expect(f.port.drain).not.toHaveBeenCalled();const operationId=f.journal()!.meta.operationId;f.project.resources[0].status="deleted";f.port.drain.mockRejectedValueOnce(Error("lost response"));expect(await f.advance()).toBe("deferred");expect(f.state.removed).toBe(false);expect(await f.advance()).toBe("deleted");expect(f.port.drain.mock.calls.map(([args])=>(args as {deletionOperationId:string}).deletionOperationId)).toEqual([operationId,operationId]);expect(f.port.reclaimThumbnail.mock.calls.map(([key])=>key)).toEqual([1,2].map(sourceVersion=>thumbnailKey({userId:input.ownerId,buildProjectId:input.buildProjectId,sourceVersion})));expect(f.state.removed).toBe(true);});
 it("waits for Pages resource retirement before final cleanup",async()=>{const f=fixture();f.project.resources[0].provider="zoebuild-cloudflare-pages-preview-v1";await f.request();expect(await f.advance()).toBe("retiring");expect(f.port.drain).not.toHaveBeenCalled();f.project.resources[0].status="deleted";expect(await f.advance()).toBe("deleted");});
 it("keeps the durable cursor after an uncertain storage response",async()=>{const f=fixture(10);await f.request();f.project.resources[0].status="deleted";f.port.reclaimThumbnail.mockRejectedValueOnce(Error("lost response"));expect(await f.advance()).toBe("deferred");expect(f.journal()!.meta.thumbnailNextVersion).toBe(1);expect(await f.advance()).toBe("retiring");expect(f.journal()!.meta.thumbnailNextVersion).toBe(9);expect(await f.advance()).toBe("deleted");expect(f.port.reclaimThumbnail).toHaveBeenCalledTimes(11);});
 it("fails closed on a late blocker and invalid command owner",async()=>{const f=fixture();await f.request();f.project.resources[0].status="deleted";f.state.blocked=1;expect(await f.advance()).toBe("deferred");expect(f.port.drain).not.toHaveBeenCalled();f.state.blocked=0;f.journal()!.meta.ownerId="foreign";await expect(f.advance()).rejects.toThrow("BUILD_DELETE_JOURNAL_INVALID");expect(f.state.removed).toBe(false);});
});
