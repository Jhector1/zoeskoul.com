import {describe,it,expect,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/db/zoe-generation-ownership",()=>({acquireZoeGenerationOwnership:vi.fn()}));
import {parseProjectMetadataChange,updateOwnedProjectMetadata} from "./projectManagementMetadata";
const expected={title:"Old title",description:null},next={title:"New title",description:"Description"};
const input={ownerId:"owner",buildProjectId:"project-1",expected,next};
function fixture(){
 const row={codeProjectId:"code-1",codeProject:expected};
 const findFirst=vi.fn().mockResolvedValue(row);
 const updateMany=vi.fn().mockResolvedValue({count:1});
 const tx={buildProject:{findFirst},codeProject:{updateMany}};
 const client={...tx,$transaction:async(fn:(p:typeof tx)=>unknown)=>fn(tx)} as unknown as PrismaClient;
 const lock={check:vi.fn(async()=>{}),close:vi.fn(async()=>{})};
 const ownership=vi.fn(async()=>lock) as unknown as NonNullable<Parameters<typeof updateOwnedProjectMetadata>[2]>;
 return {client,findFirst,updateMany,ownership,lock};
}
describe("owner-scoped project metadata",()=>{
 it("validates exact metadata fields, normalizes only new values",()=>{
  expect(parseProjectMetadataChange({expected,next:{title:" New title ",description:" "}})).toEqual({expected,next:{title:"New title",description:null}});
  for(const value of [{expected,next:{...next,ownerId:"other"}},{expected,next:{...next,title:""}},{expected,next:{...next,title:"\n\u0000a"}},{expected,next:{...next,description:123}},{expected,next,sourceVersion:3}])expect(parseProjectMetadataChange(value)).toBeNull();
 });
 it("updates only metadata under exact owner, non-archived project and old-value fences",async()=>{
  const f=fixture();expect(await updateOwnedProjectMetadata(f.client,input,f.ownership)).toBe("updated");
  expect(f.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:{id:input.buildProjectId,status:{not:"archived"},codeProject:{ownerId:"owner",archivedAt:null}}}));
  expect(f.updateMany).toHaveBeenCalledWith({where:{id:"code-1",ownerId:"owner",archivedAt:null,...expected},data:next});
  expect(f.lock.close).toHaveBeenCalledTimes(1);
 });
 it("does not acquire a lock or write a foreign or unavailable project",async()=>{
  const f=fixture();f.findFirst.mockResolvedValueOnce(null);
  expect(await updateOwnedProjectMetadata(f.client,input,f.ownership)).toBe("not-found");expect(f.ownership).not.toHaveBeenCalled();expect(f.updateMany).not.toHaveBeenCalled();
 });
 it("rejects stale metadata and releases the lock",async()=>{
  const f=fixture();f.findFirst.mockResolvedValueOnce({id:"project-1"}).mockResolvedValueOnce({codeProjectId:"code-1",codeProject:next});
  expect(await updateOwnedProjectMetadata(f.client,input,f.ownership)).toBe("conflict");expect(f.updateMany).not.toHaveBeenCalled();expect(f.lock.close).toHaveBeenCalled();
 });
 it("rejects a busy project and concurrent metadata write",async()=>{
  const f=fixture();expect(await updateOwnedProjectMetadata(f.client,input,async()=>null)).toBe("busy");
  f.updateMany.mockResolvedValueOnce({count:0});expect(await updateOwnedProjectMetadata(f.client,input,f.ownership)).toBe("conflict");
 });
});
