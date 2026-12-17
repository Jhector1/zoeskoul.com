import { describe, expect, it, vi } from "vitest";
import { makeStandaloneDatabasePreviewBindingFactory, parseStandaloneDatabaseRuntimeGrant, standaloneDatabaseSourceRequiresBinding, standaloneDatabasePreviewIsLive, prepareStandaloneDatabasePreviewRevision, canPrepareStandaloneDatabasePreviewRevision, trackStandaloneDatabasePreview, forgetStandaloneDatabasePreview } from "./standaloneDatabasePreviewBinding.js";
import type { openStandaloneDatabaseSandbox } from "./standaloneDatabaseSandbox.js";
import { DatabaseRuntimeAuthorizationDenied, type requestStandaloneDatabaseRuntimeAuthority } from "./tanstackSavedSourceAuthorityClient.js";
const env={RUNNER_EXECUTION_POOL:"zoebuild"};
const source={operation:"production-build" as const,protocolVersion:1 as const,stackId:"tanstack-start-v1" as const,templateId:"tanstack-start-v1" as const,buildProjectId:"project-one",sourceVersion:2,files:[{path:"package.json",content:JSON.stringify({dependencies:{"@prisma/client":"7.8.0"}})}]};
const scope={ownerKey:`u:${"a".repeat(64)}`,projectId:"project-one",sourceVersion:2,source,workspaceRoot:"/private/workspaces",filesystemPolicy:"shared-group-v1",sandboxUser:"1000:0"};
const database=`zb_${"b".repeat(40)}`;
const grant={ok:true,bindingFingerprint:"c".repeat(64),database,username:database+"_r",password:"d".repeat(64),port:55434,caPem:"-----BEGIN CERTIFICATE-----"};
function fixture() {
  let live=true;const binding={isOpen:()=>live,close:async()=>{live=false;}};
  const open=vi.fn(async(_input:Parameters<typeof openStandaloneDatabaseSandbox>[0])=>binding);
  const request=vi.fn(async(_actor:string,input:Parameters<typeof requestStandaloneDatabaseRuntimeAuthority>[1]):Promise<unknown>=>input.action==="resolve"?grant:{ok:true});
  return {binding,open,request,deps:{env,open,request}};
}
describe("Scoped database preview runtime binding",()=>{
  it("derives binding from admitted source, never project selection",async()=>{const f=fixture();const ordinary={...source,files:[{path:"package.json",content:"{}"}]};expect(makeStandaloneDatabasePreviewBindingFactory({...scope,source:ordinary},f.deps)).toBeUndefined();expect(()=>makeStandaloneDatabasePreviewBindingFactory({...scope,projectId:"project-two"},f.deps)).toThrow();expect(()=>makeStandaloneDatabasePreviewBindingFactory(scope,{...f.deps,env:{RUNNER_EXECUTION_POOL:"student"}})).toThrow();expect(f.request).not.toHaveBeenCalled();const other={...scope,projectId:"project-two",source:{...source,buildProjectId:"project-two"}};await makeStandaloneDatabasePreviewBindingFactory(other,f.deps)!();expect(f.request.mock.calls[0]![1]).toMatchObject({projectId:"project-two",sourceVersion:2});});
  it("does not treat partial native database source as a stateless application",()=>{expect(standaloneDatabaseSourceRequiresBinding({files:[{path:"prisma/schema.prisma",content:"schema"}]})).toBe(true);expect(standaloneDatabaseSourceRequiresBinding({files:[{path:"prisma/migrations/init/migration.sql",content:"SQL"}]})).toBe(true);expect(standaloneDatabaseSourceRequiresBinding({files:[{path:"package.json",content:"{}"}]})).toBe(false);});
  it("rejects root sandbox, incorrect filesystem policy and invalid actor before credentials",()=>{const f=fixture();for(const override of [{sandboxUser:"0:0"},{filesystemPolicy:"unsafe"},{ownerKey:"owner"}])expect(()=>makeStandaloneDatabasePreviewBindingFactory({...scope,...override},f.deps)).toThrow();expect(f.request).not.toHaveBeenCalled();});
  it("validates the runtime-only grant and refuses extra fields",()=>{expect(parseStandaloneDatabaseRuntimeGrant(grant).username).toBe(database+"_r");for(const override of [{username:database+"_m"},{password:"bad"},{port:0},{database:"learnoir_db"},{host:"attacker"},{migrationPassword:"leak"}])expect(()=>parseStandaloneDatabaseRuntimeGrant({...grant,...override})).toThrow();});
  it("opens the canonical private Unix binding and separates revocation from an outage",async()=>{const f=fixture();const factory=makeStandaloneDatabasePreviewBindingFactory(scope,f.deps)!;expect(await factory()).toBe(f.binding);const v=f.open.mock.calls[0]![0];expect(v.scope).toEqual({ownerKey:scope.ownerKey,projectId:scope.projectId,sourceVersion:2,environment:"development"});expect(v.renewOnAuthorization).toBe(true);expect(v.leaseMs).toBe(15*60_000);expect(v.target).toMatchObject({host:"127.0.0.1",port:55434,purpose:"runtime",transport:"private-unix",database});expect(await v.authorize()).toBe(true);expect(f.request.mock.calls[1]![1]).toEqual({action:"authorize",projectId:scope.projectId,sourceVersion:2,bindingFingerprint:grant.bindingFingerprint});f.request.mockRejectedValueOnce(new DatabaseRuntimeAuthorizationDenied());expect(await v.authorize()).toBe(false);f.request.mockRejectedValueOnce(Error("outage"));await expect(v.authorize()).rejects.toThrow("outage");f.request.mockResolvedValueOnce({...grant});await expect(v.authorize()).rejects.toThrow("AUTHORITY_UNAVAILABLE");});
  it("fails closed on malformed authority response without opening a socket",async()=>{const f=fixture();f.request.mockResolvedValueOnce({ok:true});await expect(makeStandaloneDatabasePreviewBindingFactory(scope,f.deps)!()).rejects.toThrow();expect(f.open).not.toHaveBeenCalled();});
  it("never reuses a missing, expired or unexpected database binding",async()=>{const f=fixture();const id="test-container";try{expect(standaloneDatabasePreviewIsLive(id,true,env)).toBe(false);expect(standaloneDatabasePreviewIsLive(id,false,env)).toBe(true);trackStandaloneDatabasePreview(id,f.binding);expect(standaloneDatabasePreviewIsLive(id,true,env)).toBe(true);expect(standaloneDatabasePreviewIsLive(id,false,env)).toBe(false);expect(standaloneDatabasePreviewIsLive(id,true,{RUNNER_EXECUTION_POOL:"student"})).toBe(false);await f.binding.close();expect(standaloneDatabasePreviewIsLive(id,true,env)).toBe(false);}finally{forgetStandaloneDatabasePreview(id);}});
});


describe("exact database revision handover",()=>{
 const next={...source,sourceVersion:3};
 const lease={mode:"development",ownerKey:scope.ownerKey,buildProjectId:scope.projectId,sourceVersion:2,containerId:"handover-container"} as Parameters<typeof prepareStandaloneDatabasePreviewRevision>[0];
 async function handoverFixture(){
   const f=fixture();let available=true;
   const binding={...f.binding,isAvailable:()=>available,suspendForRevision:vi.fn(()=>{available=false;return true;}),resumeAfterRevision:vi.fn(async()=>{
     available=await f.open.mock.calls[0]![0].authorize();return available;
   })};
   f.open.mockResolvedValueOnce(binding);
   const actual=await makeStandaloneDatabasePreviewBindingFactory(scope,f.deps)!();
   expect(actual).toBe(binding);trackStandaloneDatabasePreview(lease.containerId,binding);
   return {f,binding};
 }
 it("suspends, compares the entire target, and changes only revision authority after commit",async()=>{
   const {f,binding}=await handoverFixture();try{
    expect(canPrepareStandaloneDatabasePreviewRevision(lease)).toBe(true);
    f.request.mockResolvedValueOnce({...grant,bindingFingerprint:"e".repeat(64)});
    const complete=await prepareStandaloneDatabasePreviewRevision(lease,next);expect(complete).not.toBeNull();
    expect(binding.isAvailable()).toBe(false);expect(binding.resumeAfterRevision).not.toHaveBeenCalled();
    expect(f.request.mock.calls[1]![1]).toEqual({action:"rebind",projectId:scope.projectId,sourceVersion:3,previousSourceVersion:2,previousBindingFingerprint:grant.bindingFingerprint});
    await complete!();expect(binding.isAvailable()).toBe(true);
    expect(f.request.mock.calls[2]![1]).toEqual({action:"authorize",projectId:scope.projectId,sourceVersion:3,bindingFingerprint:"e".repeat(64)});
    await expect(complete!()).rejects.toThrow();
   }finally{forgetStandaloneDatabasePreview(lease.containerId);}
 });
 it("refuses a changed credential or foreign owner without resuming",async()=>{
   const {f,binding}=await handoverFixture();try{
    expect(await prepareStandaloneDatabasePreviewRevision({...lease,ownerKey:"foreign"},next)).toBeNull();
    expect(binding.suspendForRevision).not.toHaveBeenCalled();
    f.request.mockResolvedValueOnce({...grant,bindingFingerprint:"e".repeat(64),password:"f".repeat(64)});
    expect(await prepareStandaloneDatabasePreviewRevision(lease,next)).toBeNull();
    expect(binding.isAvailable()).toBe(false);expect(binding.resumeAfterRevision).not.toHaveBeenCalled();
   }finally{forgetStandaloneDatabasePreview(lease.containerId);}
 });
 it("closes the binding if fresh post-commit authorization is denied",async()=>{
   const {f,binding}=await handoverFixture();try{
    f.request.mockResolvedValueOnce({...grant,bindingFingerprint:"e".repeat(64)});
    const complete=await prepareStandaloneDatabasePreviewRevision(lease,next);
    f.request.mockRejectedValueOnce(new DatabaseRuntimeAuthorizationDenied());
    await expect(complete!()).rejects.toThrow();expect(binding.isOpen()).toBe(false);
   }finally{forgetStandaloneDatabasePreview(lease.containerId);}
 });
});
