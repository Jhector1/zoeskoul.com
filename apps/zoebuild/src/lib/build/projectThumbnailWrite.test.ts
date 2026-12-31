import {describe,expect,it,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/db/zoe-generation-ownership",()=>({acquireZoeGenerationOwnership:async()=>{throw Error("unexpected default ownership");}}));
import {withOwnedThumbnailWrite} from "./projectThumbnailWrite";
const scope={userId:"owner_a",buildProjectId:"project_a",sourceVersion:2};
function fixture(){
 let row:Record<string,any>|null=null;
 const find=vi.fn(async()=>({id:scope.buildProjectId} as {id:string}|null));
 const tx={buildProject:{findFirst:find},buildRun:{findUnique:async()=>row,create:vi.fn(async(args:any)=>{row={...args.data,updatedAt:new Date()};}),updateMany:vi.fn(async(args:any)=>{if(!row)return {count:0};Object.assign(row,args.data);return {count:1};})}};
 const client={...tx,$transaction:async(fn:(x:typeof tx)=>Promise<unknown>)=>fn(tx)} as unknown as PrismaClient;
 const ownership=async(projectId:string)=>({projectId,check:async()=>{},close:async()=>{}});
 const run=(write:(id:string)=>Promise<void>)=>withOwnedThumbnailWrite(client,scope,"a".repeat(64),write,ownership);
 return {tx,find,row:()=>row,run};
}
describe("thumbnail durable write boundary",()=>{
 it("journals before writing and completes after the callback",async()=>{const f=fixture();await f.run(async(id)=>{expect(f.row()?.status).toBe("running");expect(f.row()?.meta.operationId).toBe(id);expect(f.row()?.meta.replace).toBe(false);});expect(f.row()?.status).toBe("succeeded");});
 it("denies archived or foreign scope before a write",async()=>{const f=fixture();f.find.mockResolvedValue(null);const write=vi.fn(async()=>{});await expect(f.run(write)).rejects.toThrow("BUILD_THUMBNAIL_WRITE_DENIED");expect(write).not.toHaveBeenCalled();expect(f.tx.buildRun.create).not.toHaveBeenCalled();});
 it("retains an ambiguous write and refuses replay",async()=>{const f=fixture();await expect(f.run(async()=>{throw Error("lost response");})).rejects.toThrow("lost response");expect(f.row()?.status).toBe("running");const write=vi.fn(async()=>{});await expect(f.run(write)).rejects.toThrow("BUILD_THUMBNAIL_WRITE_UNCERTAIN");expect(write).not.toHaveBeenCalled();});
});
