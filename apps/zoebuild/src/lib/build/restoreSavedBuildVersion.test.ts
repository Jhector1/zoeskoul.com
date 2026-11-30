import {beforeEach, describe, expect, it, vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";

const mocks=vi.hoisted(()=>({save:vi.fn(),parse:vi.fn(),spec:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/db",()=>({Prisma:{TransactionIsolationLevel:{Serializable:"Serializable"}}}));
vi.mock("@zoeskoul/build-application",()=>({parseProjectSpecification:mocks.spec}));
vi.mock("@zoeskoul/learner-workspace/ide/fsTree",()=>({pathOf:()=>"src/routes/index.tsx"}));
vi.mock("@zoeskoul/platform-server/projects/saveCodeProject",()=>({
  ProjectVersionConflictError:class extends Error{},saveCodeProjectInTransaction:mocks.save,
}));
vi.mock("./buildWorkspaceMutation",()=>({parseBuildWorkspaceMutation:mocks.parse}));
vi.mock("./prismaManagedBinaryPort",()=>({isManagedInternalHistoryNote:(note:string|null)=>note==="ZoeBuild internal managed history restore"}));
import {restoreSavedBuildVersion} from "./restoreSavedReactVersion";
import {ORDINARY_HISTORY_RESTORE_NOTE} from "./savedRevisionRestorePolicy";

const settings={zoeBuild:{stackId:"tanstack-start-v1",templateId:"tanstack-start-v1"}};
const meta={stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",keep:"current metadata"};
const old={language:"typescript",nodes:[],entryFileId:"a",activeFileId:"a",value:"before"};
const args={ownerId:"owner-a",buildProjectId:"build-a",expectedVersion:42,restoreVersion:41,stackId:"tanstack-start-v1" as const};
function fixture(){
  const head={id:"code-a",currentVersion:42,workspace:{...old,value:"after"},settings,meta,language:"typescript",visibility:"private",shareToken:null,title:"Project",description:null,scopeKind:"personal",subjectId:null,moduleId:null,assignmentId:null,scopeKey:"scope"};
  const target={snapshot:old,settings,meta:{...meta,keep:"historical metadata"},note:null as string|null};
  const current={id:"build-a",stackId:"tanstack-start-v1",codeProject:head,runs:[] as {id:string}[],commerceStore:null};
  const tx={buildProject:{findFirst:vi.fn(async()=>current as typeof current|null),update:vi.fn()},
    codeProjectRevision:{findUnique:vi.fn(async (query:{where:{projectId_version:{version:number}}})=>query.where.projectId_version.version===41?target:query.where.projectId_version.version===43?{snapshot:old,settings,meta,note:ORDINARY_HISTORY_RESTORE_NOTE}:{meta})},
    buildManagedBinaryRevision:{findMany:vi.fn(async()=>[] as {sourceVersion:number}[])},
    codeProject:{updateMany:vi.fn(async()=>({count:1}))}};
  const transact=vi.fn(async (fn:(v:typeof tx)=>unknown)=>fn(tx));
  return {head,target,current,tx,transact,client:{$transaction:transact} as unknown as PrismaClient};
}
beforeEach(()=>{vi.resetAllMocks();mocks.parse.mockImplementation(x=>x);mocks.save.mockResolvedValue({version:43,changed:true,workspaceChanged:true});});
describe("same-stack ordinary restore transaction (mocked persistence ports)",()=>{
  it("restores the exact server snapshot through the existing CAS writer with a hidden immutable runtime revision",async()=>{
    const f=fixture();expect(await restoreSavedBuildVersion(f.client,args)).toEqual({sourceVersion:43,changed:true,specificationRestored:false});
    expect(f.transact).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:"Serializable"});
    expect(f.tx.buildProject.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:{id:"build-a",stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId:"owner-a",archivedAt:null}}}));
    expect(mocks.save).toHaveBeenCalledWith(f.tx,expect.objectContaining({projectId:"code-a",ownerId:"owner-a",workspace:old,settings,baseVersion:42,createRevision:true,revisionNote:ORDINARY_HISTORY_RESTORE_NOTE,meta:expect.objectContaining({stackId:"tanstack-start-v1",activeHistoryVersion:41,activeHistorySourceVersion:43,keep:"current metadata"})}));
    expect(f.tx.buildManagedBinaryRevision.findMany).toHaveBeenCalledWith({where:{buildProjectId:"build-a",sourceVersion:{in:[42,41]}},select:{sourceVersion:true}});
    expect(f.tx.buildProject.update).not.toHaveBeenCalled();expect(mocks.spec).not.toHaveBeenCalled();
  });
  it("rejects managed manifests, internal revisions and invalid workspace without writing",async()=>{
    for(const version of [41,42]){const f=fixture();f.tx.buildManagedBinaryRevision.findMany.mockResolvedValue([{sourceVersion:version}]);await expect(restoreSavedBuildVersion(f.client,args)).rejects.toThrow("BUILD_HISTORY_STACK_UNSUPPORTED");}
    const f=fixture();f.target.note="ZoeBuild internal managed history restore";await expect(restoreSavedBuildVersion(f.client,args)).rejects.toThrow("BUILD_HISTORY_STACK_UNSUPPORTED");
    const g=fixture();mocks.parse.mockImplementation(()=>{throw Error("invalid workspace")});await expect(restoreSavedBuildVersion(g.client,args)).rejects.toThrow("invalid workspace");
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("rejects stale or busy heads and wrong owner before any source mutation",async()=>{
    const a=fixture();a.head.currentVersion=43;await expect(restoreSavedBuildVersion(a.client,args)).rejects.toThrow("BUILD_HISTORY_STALE");
    const b=fixture();b.current.runs.push({id:"busy"});await expect(restoreSavedBuildVersion(b.client,args)).rejects.toThrow("BUILD_HISTORY_STALE");
    const c=fixture();c.tx.buildProject.findFirst.mockResolvedValue(null);expect(await restoreSavedBuildVersion(c.client,args)).toBeNull();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("refuses to commit a changed head if its internal revision was not created",async()=>{
    const f=fixture();f.tx.codeProjectRevision.findUnique.mockImplementation(async query=>query.where.projectId_version.version===41?f.target:{meta});
    await expect(restoreSavedBuildVersion(f.client,args)).rejects.toThrow("BUILD_HISTORY_STALE");
  });
  it("rejects an internal ordinary record as a visible restore target",async()=>{
    const f=fixture();f.target.note=ORDINARY_HISTORY_RESTORE_NOTE;
    await expect(restoreSavedBuildVersion(f.client,args)).rejects.toThrow("BUILD_HISTORY_STACK_UNSUPPORTED");
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("keeps identical-source selections on the existing CAS head",async()=>{
    const f=fixture();f.head.workspace=old;expect(await restoreSavedBuildVersion(f.client,args)).toEqual({sourceVersion:42,changed:false,specificationRestored:false});
    expect(f.tx.codeProject.updateMany).toHaveBeenCalledWith(expect.objectContaining({where:{id:"code-a",ownerId:"owner-a",archivedAt:null,currentVersion:42},data:{meta:expect.objectContaining({activeHistoryVersion:41,activeHistorySourceVersion:42})}}));
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
