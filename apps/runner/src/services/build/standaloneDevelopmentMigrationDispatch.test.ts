import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Exercise the actual admission predicate without touching the host's operator marker.
const admission = vi.hoisted(() => ({ marker: "", directory: "" }));
vi.mock("./zoebuildPreviewAdmission.js", async (original) => {
  const actual = await original<typeof import("./zoebuildPreviewAdmission.js")>();
  return { ...actual, assertZoebuildPreviewAdmissionOpen: () => {
    if (!admission.marker) throw new actual.ZoebuildPreviewMaintenanceError();
    actual.assertZoebuildPreviewAdmissionOpen(admission.marker);
  } };
});
beforeEach(() => {
  admission.directory = mkdtempSync(join(tmpdir(), "zoebuild-test-admission-"));
  admission.marker = join(admission.directory, "open");
  writeFileSync(admission.marker, "", { mode: 0o600, flag: "wx" });
});
afterEach(() => {
  if (admission.directory) rmSync(admission.directory, { recursive: true, force: true });
  admission.marker = admission.directory = "";
});
import type {ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
import type {StandaloneDevelopmentMigrationExecutionScope,StandaloneDatabaseSandbox,openStandaloneDatabaseSandbox} from "./standaloneDatabaseSandbox.js";
const h=vi.hoisted(()=>({execute:vi.fn(),open:vi.fn(),authorize:vi.fn()}));
vi.mock("./tanstackWorkerBuild.js",()=>({executeTanstackWorkerDevelopmentMigration:h.execute,executeTanstackWorkerVerificationMigration:vi.fn()}));
vi.mock("./tanstackPreviewSourceAuthorization.js",()=>({authorizeTanstackBuildDependencies:h.authorize}));
vi.mock("./standaloneDatabaseSandbox.js",async original=>({...await original<typeof import("./standaloneDatabaseSandbox.js")>(),openStandaloneDatabaseSandbox:h.open}));
import {dispatchStandaloneDevelopmentMigration,makeDevelopmentMigrationWorkerAuthority} from "./standaloneDevelopmentMigrationDispatch.js";
import {sharedPreviewProjectDrains} from "./sharedPreviewRuntimeState.js";
import {sharedFullStackPreviews} from "./sharedPreviewRegistry.js";
import {workerVerificationSnapshot} from "./tanstackWorkerRuntimePolicy.js";
import {isStandaloneDevelopmentMigrationExecutionScope} from "./standaloneDatabaseSandbox.js";
const request:ProductionBuildJobRequestV1={protocolVersion:1,operation:"production-build",buildProjectId:"project-dev",sourceVersion:2,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[{path:"prisma/migrations/20260101_initial/migration.sql",content:"CREATE TABLE fixture(id integer PRIMARY KEY);"}]};
const identity={ownerKey:"u:"+"a".repeat(64),projectId:request.buildProjectId,sourceVersion:2,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:workerVerificationSnapshot(request)};
const runner={workspaceRoot:"/fixture/workspaces",filesystemPolicy:"shared-group-v1",sandboxUser:"1000:0"};
const receipt={state:"migration-complete",attemptId:identity.attemptId,snapshotSha256:identity.snapshotSha256,sourceVersion:2,projectId:identity.projectId};
const ack={ok:true};
const db="zb_"+"b".repeat(40);
const grant=()=>({ok:true,bindingFingerprint:"c".repeat(64),database:db,username:db+"_m",password:"d".repeat(64),port:55434,caPem:"-----BEGIN CERTIFICATE-----",expiresAtMs:Date.now()+60000});
const authority=()=>({preflight:vi.fn(async(_s:typeof identity):Promise<unknown>=>ack),admit:vi.fn(async(_s:typeof identity,_history:unknown):Promise<unknown>=>ack),resolve:vi.fn(async(_s:typeof identity):Promise<unknown>=>grant()),authorize:vi.fn(async(_s:typeof identity,_fingerprint:string):Promise<unknown>=>ack),complete:vi.fn(async(_s:typeof identity):Promise<unknown>=>ack)});
function register(close:()=>Promise<void>,ownerKey=identity.ownerKey,buildProjectId=identity.projectId){const id=ownerKey+buildProjectId;sharedFullStackPreviews.register({id,ownerKey,buildProjectId,sourceVersion:2,identity:{sourceFingerprint:"source",dependencyFingerprint:"deps",runtimeImageId:`sha256:${"b".repeat(64)}`,fingerprint:"fixture"},containerId:"container-"+id,basePath:"/preview/",createdAt:1,lastActivityAt:1,close});return id;}
let observed:StandaloneDevelopmentMigrationExecutionScope|undefined;
const binding:StandaloneDatabaseSandbox={isOpen:()=>true,close:async()=>{}};
beforeEach(()=>{vi.resetAllMocks();observed=undefined;vi.stubEnv("RUNNER_EXECUTION_POOL","zoebuild");h.open.mockResolvedValue(binding);h.execute.mockImplementation(async(_request:ProductionBuildJobRequestV1,_owner:string,plan:{scope:StandaloneDevelopmentMigrationExecutionScope;openMigrationBinding(s:StandaloneDevelopmentMigrationExecutionScope):Promise<StandaloneDatabaseSandbox>})=>{observed=plan.scope;expect(isStandaloneDevelopmentMigrationExecutionScope(plan.scope)).toBe(true);expect(await plan.openMigrationBinding(plan.scope)).toBe(binding);return receipt;});});
afterEach(async()=>{for(const l of sharedFullStackPreviews.list())await sharedFullStackPreviews.close(l.id).catch(()=>undefined);sharedFullStackPreviews.resetForTests();sharedPreviewProjectDrains.reset();vi.unstubAllEnvs();});
describe("candidate-bound development migration dispatch",()=>{
 it("drains only the exact project before admission and releases only after completion",async()=>{const closed=vi.fn(async()=>{}),other=vi.fn(async()=>{});register(closed);const otherId=register(other,"u:"+"f".repeat(64));const a=authority();a.admit.mockImplementationOnce(async()=>{expect(closed).toHaveBeenCalledOnce();expect(sharedFullStackPreviews.get(otherId)).not.toBeNull();expect(()=>sharedPreviewProjectDrains.beginStart(identity.ownerKey,identity.projectId)).toThrow();return ack;});a.complete.mockImplementationOnce(async()=>{expect(observed&&isStandaloneDevelopmentMigrationExecutionScope(observed)).toBe(true);expect(()=>sharedPreviewProjectDrains.beginStart(identity.ownerKey,identity.projectId)).toThrow();return ack;});const result=await dispatchStandaloneDevelopmentMigration(request,identity,runner,a);expect(result.state).toBe("development-migration-history-verified");expect(a.admit).toHaveBeenCalledWith(identity,[{name:"20260101_initial",checksum:expect.stringMatching(/^[a-f0-9]{64}$/)}]);expect(a.resolve).toHaveBeenCalledOnce();expect(a.complete).toHaveBeenCalledOnce();expect(other).not.toHaveBeenCalled();expect(observed&&isStandaloneDevelopmentMigrationExecutionScope(observed)).toBe(false);sharedPreviewProjectDrains.beginStart(identity.ownerKey,identity.projectId)();const input=h.open.mock.calls[0]![0] as Parameters<typeof openStandaloneDatabaseSandbox>[0];expect(input.target).toMatchObject({purpose:"migration",transport:"private-unix",username:db+"_m"});expect(input.renewOnAuthorization).toBeUndefined();expect(await input.authorize()).toBe(false);});
 it("requires exact candidate and signed source before draining or requesting authority",async()=>{const a=authority();await expect(dispatchStandaloneDevelopmentMigration(request,{...identity,snapshotSha256:"f".repeat(64)},runner,a)).rejects.toThrow();h.authorize.mockImplementationOnce(()=>{throw Error("invalid dependency seal");});await expect(dispatchStandaloneDevelopmentMigration(request,identity,runner,a)).rejects.toThrow("invalid dependency seal");expect(a.admit).not.toHaveBeenCalled();expect(h.execute).not.toHaveBeenCalled();sharedPreviewProjectDrains.beginStart(identity.ownerKey,identity.projectId)();});
 it("rejects a denied ticket before closing a preview or claiming a journal",async()=>{const close=vi.fn(async()=>{});register(close);const a=authority();a.preflight.mockResolvedValueOnce({ok:false});await expect(dispatchStandaloneDevelopmentMigration(request,identity,runner,a)).rejects.toThrow();expect(close).not.toHaveBeenCalled();expect(a.admit).not.toHaveBeenCalled();expect(h.execute).not.toHaveBeenCalled();sharedPreviewProjectDrains.beginStart(identity.ownerKey,identity.projectId)();});
 it("rejects pending startup before a durable claim",async()=>{const a=authority(),finish=sharedPreviewProjectDrains.beginStart(identity.ownerKey,identity.projectId);try{await expect(dispatchStandaloneDevelopmentMigration(request,identity,runner,a)).rejects.toThrow("startup in progress");expect(a.admit).not.toHaveBeenCalled();expect(h.execute).not.toHaveBeenCalled();}finally{finish();}});
 it("retains exclusion if preview teardown cannot be verified",async()=>{let fail=true;register(async()=>{if(fail)throw Error("teardown failed");});const a=authority();try{await expect(dispatchStandaloneDevelopmentMigration(request,identity,runner,a)).rejects.toThrow("teardown failed");expect(a.admit).not.toHaveBeenCalled();expect(a.resolve).not.toHaveBeenCalled();expect(()=>sharedPreviewProjectDrains.beginStart(identity.ownerKey,identity.projectId)).toThrow();}finally{fail=false;}});
 it("never dispatches a denied durable admission",async()=>{const a=authority();a.admit.mockResolvedValueOnce({ok:false});await expect(dispatchStandaloneDevelopmentMigration(request,identity,runner,a)).rejects.toThrow();expect(h.execute).not.toHaveBeenCalled();expect(a.resolve).not.toHaveBeenCalled();expect(()=>sharedPreviewProjectDrains.beginStart(identity.ownerKey,identity.projectId)).toThrow();});
 it("rejects duplicate binding claims and retains the attempt",async()=>{const a=authority();h.execute.mockImplementationOnce(async(_r,_o,plan)=>{await plan.openMigrationBinding(plan.scope);await plan.openMigrationBinding(plan.scope);return receipt;});await expect(dispatchStandaloneDevelopmentMigration(request,identity,runner,a)).rejects.toThrow();expect(a.resolve).toHaveBeenCalledOnce();expect(a.complete).not.toHaveBeenCalled();await expect(dispatchStandaloneDevelopmentMigration(request,identity,runner,a)).rejects.toThrow();expect(a.admit).toHaveBeenCalledOnce();});
 it("never releases on worker failure, lost completion or mismatched receipt",async()=>{for(const mode of ["worker","completion","receipt"]){const a=authority();if(mode==="worker")h.execute.mockRejectedValueOnce(Error("cleanup uncertain"));if(mode==="completion")a.complete.mockRejectedValueOnce(Error("completion unavailable"));if(mode==="receipt")h.execute.mockImplementationOnce(async(_r,_o,plan)=>{await plan.openMigrationBinding(plan.scope);return {...receipt,projectId:"other"};});await expect(dispatchStandaloneDevelopmentMigration(request,identity,runner,a)).rejects.toThrow();expect(()=>sharedPreviewProjectDrains.beginStart(identity.ownerKey,identity.projectId)).toThrow();if(mode!=="completion")expect(a.complete).not.toHaveBeenCalled();sharedPreviewProjectDrains.reset();}});
 it("rejects wrong role and revocation before opening the relay",async()=>{const a=authority();a.resolve.mockResolvedValueOnce({...grant(),username:db+"_r"});await expect(dispatchStandaloneDevelopmentMigration(request,identity,runner,a)).rejects.toThrow();expect(h.open).not.toHaveBeenCalled();sharedPreviewProjectDrains.reset();const b=authority();b.authorize.mockResolvedValueOnce({ok:false});await expect(dispatchStandaloneDevelopmentMigration(request,identity,runner,b)).rejects.toThrow();expect(h.open).not.toHaveBeenCalled();});
});


describe("authenticated development migration callback composition",()=>{
 it("binds every callback to one exact identity and opaque ticket",async()=>{
  const token="opaque."+"f".repeat(64),transport=vi.fn(async(_actor:string,_input:unknown)=>({ok:true}));
  const a=makeDevelopmentMigrationWorkerAuthority(identity,token,transport);
  const history=[{name:"init",checksum:"a".repeat(64)}];
  await a.preflight(identity);await a.admit(identity,history);await a.resolve(identity);await a.authorize(identity,"c".repeat(64));await a.complete(identity);
  const {ownerKey,...rest}=identity;
  expect(transport.mock.calls).toEqual([[ownerKey,{...rest,ticket:token,action:"preflight"}],[ownerKey,{...rest,ticket:token,action:"admit",history}],[ownerKey,{...rest,ticket:token,action:"resolve"}],[ownerKey,{...rest,ticket:token,action:"authorize",bindingFingerprint:"c".repeat(64)}],[ownerKey,{...rest,ticket:token,action:"complete"}]]);
  await expect(a.resolve({...identity,sourceVersion:3})).rejects.toThrow();
  await expect(a.authorize({...identity,ownerKey:"u:"+"f".repeat(64)},"c".repeat(64))).rejects.toThrow();
  await expect(a.authorize({...identity,snapshotSha256:"e".repeat(64)},"c".repeat(64))).rejects.toThrow();
  vi.stubEnv("RUNNER_EXECUTION_POOL","zoeskoul-learning");await expect(a.authorize(identity,"c".repeat(64))).rejects.toThrow();expect(transport).toHaveBeenCalledTimes(5);
 });
});

it("uses only trusted server apply for existing data and releases drain after exact acknowledgement",async()=>{
 const close=vi.fn(async()=>{});register(close);
 const a={...authority(),preflight:vi.fn(async()=>({ok:true,mode:"trusted-additive"})),trustedApply:vi.fn(async(_s:typeof identity,_files:unknown)=>ack)};
 await expect(dispatchStandaloneDevelopmentMigration(request,identity,runner,a)).resolves.toMatchObject({state:"development-migration-history-verified"});
 expect(close).toHaveBeenCalledOnce();expect(a.trustedApply).toHaveBeenCalledWith(identity,request.files);expect(a.resolve).not.toHaveBeenCalled();expect(a.complete).not.toHaveBeenCalled();expect(h.open).not.toHaveBeenCalled();expect(h.execute).not.toHaveBeenCalled();
 expect(()=>sharedPreviewProjectDrains.assertNotDraining(identity.ownerKey,identity.projectId)).not.toThrow();
});
it("never falls back to generated Prisma or releases an ambiguous trusted migration",async()=>{
 const a={...authority(),preflight:vi.fn(async()=>({ok:true,mode:"trusted-additive"})),trustedApply:vi.fn(async()=>({ok:false}))};
 await expect(dispatchStandaloneDevelopmentMigration(request,identity,runner,a)).rejects.toThrow();
 expect(h.execute).not.toHaveBeenCalled();expect(h.open).not.toHaveBeenCalled();expect(a.resolve).not.toHaveBeenCalled();expect(()=>sharedPreviewProjectDrains.assertNotDraining(identity.ownerKey,identity.projectId)).toThrow();
});
