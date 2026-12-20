import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{}}));
const vault=vi.hoisted(()=>({delete:vi.fn(async(_input:unknown)=>{}),put:vi.fn(),read:vi.fn()}));
vi.mock("@zoeskoul/platform-server/security/buildSecretStore",()=>({createBuildSecretStore:()=>vault}));
import {requestOwnedPagesOrigin,requestPagesOriginRetirementInTransaction} from "./reactPreviewPagesProvision";
import {reservePagesConfig,PAGES_PREVIEW_PROVIDER} from "./reactPreviewPagesProvisionCore";
import {resolveNativePreviewOriginConfig} from "./reactPreviewApplicationOrigin";
const project="project_one",owner="owner_one",account="a".repeat(32),operation="11111111-1111-4111-8111-111111111111",providerRef="22222222-2222-4222-8222-222222222222";
const config=reservePagesConfig(project,account,operation);
function fixture(){
 const tx={
  $queryRaw:vi.fn(async()=>[]),
  buildProject:{findFirst:vi.fn(async(_args:unknown):Promise<{id:string}|null>=>({id:project}))},
  buildResource:{
   findMany:vi.fn(async(_args:unknown):Promise<Array<{id:string;status:string;updatedAt:Date;providerRef:string|null;secretRef:string|null;config:unknown}>>=>[]),
   count:vi.fn(async(_args:unknown)=>0),
   create:vi.fn(async(_args:unknown)=>({id:"row"})),
   updateMany:vi.fn(async(_args:unknown)=>({count:1})),
  },
 };
 const client={...tx,$transaction:async(fn:(t:typeof tx)=>Promise<unknown>)=>fn(tx)} as unknown as PrismaClient;
 return {tx,client,retire:()=>requestPagesOriginRetirementInTransaction(tx as unknown as Prisma.TransactionClient,project)};
}
const row=(value:unknown=config,provider:string|null=null,secret:string|null=null,status="provisioning")=>({id:"row",status,updatedAt:new Date(0),providerRef:provider,secretRef:secret,config:value});
beforeEach(()=>{vi.clearAllMocks();vi.stubEnv("ZOEBUILD_PREVIEW_ORIGIN_PROVIDER","cloudflare-pages");vi.stubEnv("ZOEBUILD_PAGES_ACCOUNT_ID",account);vi.stubEnv("ZOEBUILD_PAGES_MAX_PROJECTS","90");});
afterEach(()=>vi.unstubAllEnvs());
describe("Pages journal admission and archival",()=>{
 it("reserves an owned provider resource without a vault or provider credential in the browser",async()=>{
  const f=fixture();expect(await requestOwnedPagesOrigin(project,owner,f.client)).toBe("pending");
  expect(f.tx.buildProject.findFirst).toHaveBeenCalledWith({where:{id:project,status:{not:"archived"},codeProject:{ownerId:owner,archivedAt:null}},select:{id:true}});
  expect(f.tx.buildResource.create).toHaveBeenCalledWith({data:expect.objectContaining({provider:PAGES_PREVIEW_PROVIDER,buildProjectId:project,status:"provisioning",config:expect.objectContaining({phase:"reserved",accountId:account})})});
  expect(vault.put).not.toHaveBeenCalled();
 });
 it("denies foreign or archived project, even with capacity",async()=>{
  const f=fixture();f.tx.buildProject.findFirst.mockResolvedValueOnce(null);await expect(requestOwnedPagesOrigin(project,owner,f.client)).rejects.toThrow("PAGES_PREVIEW_PROVISIONING_UNAVAILABLE");expect(f.tx.buildResource.create).not.toHaveBeenCalled();
 });
 it("returns durable capacity without allocating another resource",async()=>{
  const f=fixture();f.tx.buildResource.count.mockResolvedValueOnce(90);expect(await requestOwnedPagesOrigin(project,owner,f.client)).toBe("capacity");
  f.tx.buildResource.findMany.mockResolvedValueOnce([row({...config,providerCapacity:true})]);expect(await requestOwnedPagesOrigin(project,owner,f.client)).toBe("capacity");expect(f.tx.buildResource.create).not.toHaveBeenCalled();
 });
 it("rejects duplicate or account-drifted rows",async()=>{
  const f=fixture();f.tx.buildResource.findMany.mockResolvedValueOnce([row(),row()]);await expect(requestOwnedPagesOrigin(project,owner,f.client)).rejects.toThrow();
  f.tx.buildResource.findMany.mockResolvedValueOnce([row({...config,accountId:"b".repeat(32)})]);await expect(requestOwnedPagesOrigin(project,owner,f.client)).rejects.toThrow();
 });
 it("archives an unstarted reservation locally and removes its vault reference",async()=>{
  const f=fixture();f.tx.buildResource.findMany.mockResolvedValueOnce([row(config,null,"vault")]);await f.retire();expect(f.tx.buildResource.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:{status:"deleted",secretRef:null}}));expect(vault.delete).toHaveBeenCalledWith({buildProjectId:project,secretRef:"vault"});
 });
 it("never cancels an ambiguous create or an active claim",async()=>{
  const f=fixture();f.tx.buildResource.findMany.mockResolvedValueOnce([row({...config,phase:"create-pending"},null,"vault")]);await expect(f.retire()).rejects.toMatchObject({code:"BUILD_DELETE_ACTIVE_WORK"});
  f.tx.buildResource.findMany.mockResolvedValueOnce([row({...config,leaseUntil:Date.now()+100000})]);await expect(f.retire()).rejects.toMatchObject({code:"BUILD_DELETE_ACTIVE_WORK"});expect(f.tx.buildResource.updateMany).not.toHaveBeenCalled();
 });
 it("queues exact remote retirement and retains its credential",async()=>{
  const f=fixture();f.tx.buildResource.findMany.mockResolvedValueOnce([row({...config,phase:"secret",projectRef:providerRef},providerRef,"vault")]);await f.retire();
  expect(f.tx.buildResource.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:{status:"deleting",config:expect.objectContaining({phase:"retire",projectRef:providerRef})}}));expect(vault.delete).not.toHaveBeenCalled();
 });
 it("admits only exact Pages domain and existing PSL boundary",()=>{
  const env={NODE_ENV:"production",ZOEBUILD_EDITOR_ORIGIN:"https://build.zoeskoul.com",ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:"https://pages.dev",ZOEBUILD_PREVIEW_ORIGIN_PROVIDER:"cloudflare-pages"};
  expect(resolveNativePreviewOriginConfig(env).provider).toBe("cloudflare-pages");
  expect(()=>resolveNativePreviewOriginConfig({...env,ZOEBUILD_PREVIEW_ORIGIN_PROVIDER:"managed-domain"})).toThrow();
  expect(()=>resolveNativePreviewOriginConfig({...env,ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:"https://zoebuild.dev"})).toThrow();
 });
});
