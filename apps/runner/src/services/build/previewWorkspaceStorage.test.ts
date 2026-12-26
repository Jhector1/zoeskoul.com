import {describe,expect,it,vi} from "vitest";
import {mkdtemp,writeFile,link,symlink,rm,mkdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {measurePreviewWorkspace,previewWriteBytes,privateInstallBudget} from "./previewWorkspaceStorage.js";
import {SharedFullStackPreviewRegistry,type FullStackPreviewLease} from "./sharedPreviewRegistry.js";
describe("retained workspace storage",()=>{
 it("serializes concurrent near-limit starts and prevents inventory observing rejected holds",async()=>{
   const registry=new SharedFullStackPreviewRegistry();
   const admitted:number[]=[];
   const report=async(s:{pendingBytes:number})=>{
     await Promise.resolve();
     if(s.pendingBytes>100)throw Error("quota");
     admitted.push(s.pendingBytes);
   };
   const first=registry.holdStorage("owner",60,report);
   const second=registry.holdStorage("owner",60,report);
   const inventory=registry.storageInventory("owner");
   await expect(second).rejects.toThrow("quota");
   expect((await inventory).storage?.pendingBytes).toBe(60);
   const hold=await first;
   await hold.resize(18);
   const other=await registry.holdStorage("owner",75,report);
   expect(admitted).toEqual([60,18,93]);
   hold.release();other.release();
   expect((await registry.storageInventory("owner")).storage?.pendingBytes).toBe(0);
 });
 it("reserves generated files before writes and admits a cold install only with the larger budget",async()=>{
   const bytes=previewWriteBytes({files:[{path:"src/index.ts",content:"x"}]});
   expect(bytes).toBeGreaterThan(4096);
   expect(privateInstallBudget).toBeGreaterThan(bytes);
   const registry=new SharedFullStackPreviewRegistry();
   const report=vi.fn(async(s:{pendingBytes:number})=>{if(s.pendingBytes>bytes)throw Error("install over quota");});
   const hold=await registry.holdStorage("owner",bytes,report);
   await expect(hold.resize(bytes+privateInstallBudget)).rejects.toThrow("install over quota");
   expect((await registry.storageInventory("owner")).storage?.pendingBytes).toBe(bytes);
   await hold.resize(4096);
   expect((await registry.storageInventory("owner")).storage?.pendingBytes).toBe(4096);
   hold.release();
 });
 it("does not publish an empty sample for an unmeasurable failed allocation",async()=>{
   const registry=new SharedFullStackPreviewRegistry(),report=vi.fn(async()=>{});
   const hold=await registry.holdStorage("owner",100,report);
   registry.register({ownerKey:"owner",id:"lease",buildProjectId:"project",identity:{fingerprint:"1"},
     basePath:"/quarantined/lease/",measureStorage:async()=>{throw Error("unavailable");},
     reportStorage:report,close:async()=>{}} as unknown as FullStackPreviewLease);
   hold.release();
   expect((await registry.storageInventory("owner")).storage).toBeNull();
   await expect(registry.syncStorage("owner",report,false)).rejects.toThrow("UNAVAILABLE");
   expect(report).toHaveBeenCalledTimes(1);
   await registry.close("lease");
   expect(report).toHaveBeenLastCalledWith(expect.objectContaining({pendingBytes:0,bytes:0}),false);
 });
 it("measures private blocks once and does not follow external dependency paths",async()=>{
   const root=await mkdtemp(join(tmpdir(),"storage-"));
   try{
     const dir=join(root,"zoeskoul-run-"+randomUUID());
     await mkdir(dir);
     await writeFile(join(root,"shared"),Buffer.alloc(1024*1024,1));
     await writeFile(join(dir,"app"),Buffer.alloc(32768,1));
     await symlink(join(root,"shared"),join(dir,"node_modules"));
     await link(join(dir,"app"),join(dir,"alias"));
     const bytes=await measurePreviewWorkspace(root,dir);
     expect(bytes).toBeGreaterThanOrEqual(32768);expect(bytes).toBeLessThan(65536);
     await expect(measurePreviewWorkspace(root,join(root,"missing"))).rejects.toThrow();
   }finally{await rm(root,{recursive:true,force:true});}
 });
 it("keeps failed cleanup charged, isolates owners and releases only on confirmation",async()=>{
   const registry=new SharedFullStackPreviewRegistry(),report=vi.fn(async()=>{});
   const close=vi.fn().mockRejectedValueOnce(Error("mounted")).mockResolvedValue(undefined);
   registry.register({ownerKey:"owner",id:"lease",buildProjectId:"project",identity:{fingerprint:"1"},
     basePath:"/quarantined/lease/",measureStorage:async()=>123,reportStorage:report,close} as unknown as FullStackPreviewLease);
   await expect(registry.close("lease")).rejects.toThrow("mounted");
   expect((await registry.storageInventory("owner")).storage?.bytes).toBe(123);
   expect((await registry.storageInventory("other")).storage?.bytes).toBe(0);
   await registry.close("lease");
   expect(report).toHaveBeenCalledWith(expect.objectContaining({bytes:0,pendingBytes:0}),false);
 });
});
