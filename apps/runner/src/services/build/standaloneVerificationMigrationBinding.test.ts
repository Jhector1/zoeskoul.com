import {PublicationRuntimeAuthorityTimeout} from "./publicationRuntimeAuthorityBudget.js";
import {describe,expect,it,vi} from "vitest";
vi.mock("./tanstackWorkerBuild.js",()=>({executeTanstackWorkerVerificationMigration:vi.fn()}));
import {makeStandaloneVerificationMigrationBinding,parseStandaloneVerificationMigrationGrant,makeStandaloneVerificationRuntimeBinding,makeStandalonePublicationRuntimeBinding,parseStandaloneVerificationRuntimeGrant} from "./standaloneVerificationMigrationBinding.js";
import type {openStandaloneDatabaseSandbox,StandaloneVerificationExecutionScope} from "./standaloneDatabaseSandbox.js";
import type {requestStandaloneDatabaseVerificationAuthority} from "./tanstackSavedSourceAuthorityClient.js";
const scope:StandaloneVerificationExecutionScope={ownerKey:`u:${"a".repeat(64)}`,projectId:"pilot-project",sourceVersion:2,environment:"verification",attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:"b".repeat(64)};
const env={RUNNER_EXECUTION_POOL:"zoebuild",ZOEBUILD_GENERAL_WORKER_VERIFICATION:"1",ZOEBUILD_APP_DB_VERIFICATION_PILOT_SCOPE:`${scope.projectId}:${scope.sourceVersion}:${scope.attemptId}:${scope.snapshotSha256}`};
const runner={workspaceRoot:"/private/workspaces",filesystemPolicy:"shared-group-v1",sandboxUser:"1000:0"};
const database=`zb_${"c".repeat(40)}`;
const grant=()=>({ok:true,bindingFingerprint:"d".repeat(64),database,username:database+"_m",password:"e".repeat(64),port:55434,caPem:"-----BEGIN CERTIFICATE-----",expiresAtMs:Date.now()+60_000});
function fixture(){const g=grant();const binding={isOpen:()=>true,close:async()=>{}};const open=vi.fn(async(_input:Parameters<typeof openStandaloneDatabaseSandbox>[0])=>binding);const request=vi.fn(async(_actor:string,input:Parameters<typeof requestStandaloneDatabaseVerificationAuthority>[1],_options?:Parameters<typeof requestStandaloneDatabaseVerificationAuthority>[2]):Promise<unknown>=>input.action==="resolve"?g:{ok:true});return {g,binding,open,request,deps:{env,request,open}};}
describe("Scoped verification migration binding",()=>{
 it("rejects wrong pool, attempt, source, owner format and root sandbox before authority",()=>{const f=fixture();for(const s of [{...scope,attemptId:"bad"},{...scope,sourceVersion:-1},{...scope,ownerKey:"owner"}])expect(()=>makeStandaloneVerificationMigrationBinding(s,runner,f.deps)).toThrow();expect(()=>makeStandaloneVerificationMigrationBinding(scope,{...runner,sandboxUser:"0:0"},f.deps)).toThrow();expect(()=>makeStandaloneVerificationMigrationBinding(scope,runner,{...f.deps,env:{...env,RUNNER_EXECUTION_POOL:"student"}})).toThrow();expect(f.request).not.toHaveBeenCalled();});
 it("rejects drift between binding plan and candidate",async()=>{const f=fixture();const factory=makeStandaloneVerificationMigrationBinding(scope,runner,f.deps);await expect(factory({...scope,snapshotSha256:"f".repeat(64)})).rejects.toThrow();expect(f.request).not.toHaveBeenCalled();});
 it("requires exact migration-only grant, bounded expiry and no arbitrary host",()=>{expect(parseStandaloneVerificationMigrationGrant(grant()).username).toBe(database+"_m");for(const override of [{username:database+"_r"},{host:"attacker"},{expiresAtMs:1},{password:"bad"},{database:"learnoir_db"}])expect(()=>parseStandaloneVerificationMigrationGrant({...grant(),...override})).toThrow();});
 it("opens private Unix fixed lease and reauthorizes exact attempt without secrets",async()=>{const f=fixture();expect(await makeStandaloneVerificationMigrationBinding(scope,runner,f.deps)(scope)).toBe(f.binding);const v=f.open.mock.calls[0]![0];expect(v.scope).toEqual(scope);expect(v.target).toMatchObject({host:"127.0.0.1",transport:"private-unix",purpose:"migration",database});expect(v.renewOnAuthorization).toBeUndefined();expect(v.leaseMs).toBeGreaterThan(0);expect(v.leaseMs).toBeLessThanOrEqual(60_000);expect(await v.authorize()).toBe(true);expect(f.request.mock.calls[1]![1]).toEqual({action:"authorize",projectId:scope.projectId,sourceVersion:2,attemptId:scope.attemptId,snapshotSha256:scope.snapshotSha256,bindingFingerprint:f.g.bindingFingerprint});f.request.mockResolvedValueOnce({ok:true,extra:true});expect(await v.authorize()).toBe(false);f.request.mockRejectedValueOnce(Error("outage"));expect(await v.authorize()).toBe(false);});
 it("does not reopen an already claimed migration binding",async()=>{const f=fixture();const factory=makeStandaloneVerificationMigrationBinding(scope,runner,f.deps);await factory(scope);await expect(factory(scope)).rejects.toThrow();expect(f.open).toHaveBeenCalledOnce();expect(f.request).toHaveBeenCalledOnce();});
 it("does not open relay on denied or malformed grant",async()=>{const f=fixture();f.request.mockResolvedValueOnce({ok:true});await expect(makeStandaloneVerificationMigrationBinding(scope,runner,f.deps)(scope)).rejects.toThrow();expect(f.open).not.toHaveBeenCalled();});
});

describe("Scoped verification runtime binding",()=>{
 const runtimeEnv={...env},browserSha256="1".repeat(64);
 it("requires a valid plan digest and rejects migration role",async()=>{
  const f=fixture();expect(()=>makeStandaloneVerificationRuntimeBinding(scope,runner,"bad",f.deps)).toThrow();
  expect(()=>parseStandaloneVerificationRuntimeGrant(f.g)).toThrow();
  const deps={...f.deps,env:runtimeEnv};f.request.mockResolvedValueOnce(f.g);await expect(makeStandaloneVerificationRuntimeBinding(scope,runner,browserSha256,deps)(scope)).rejects.toThrow();expect(f.open).not.toHaveBeenCalled();
 });
 it("opens one bounded runtime-only Unix relay and revokes on authority denial",async()=>{
  const f=fixture(),active={...runtimeEnv},g={...f.g,username:database+"_r"};f.request.mockResolvedValueOnce(g);
  const factory=makeStandaloneVerificationRuntimeBinding(scope,runner,browserSha256,{...f.deps,env:active});
  expect(await factory(scope)).toBe(f.binding);const input=f.open.mock.calls[0]![0];
  expect(input.target).toMatchObject({purpose:"runtime",username:database+"_r",transport:"private-unix"});
  expect(input.renewOnAuthorization).toBeUndefined();expect(input.leaseMs).toBeLessThanOrEqual(60_000);
  expect(await input.authorize()).toBe(true);expect(f.request.mock.calls[1]![1]).toMatchObject({action:"runtime-authorize",bindingFingerprint:g.bindingFingerprint});
  expect(f.request.mock.calls[0]![1]).toMatchObject({action:"runtime-resolve",browserSha256});f.request.mockResolvedValueOnce({ok:false});expect(await input.authorize()).toBe(false);await expect(factory(scope)).rejects.toThrow();expect(f.open).toHaveBeenCalledOnce();
 });
});

it("selects the publication authorization budget only for the trusted publication runtime",async()=>{
 const f=fixture(),browserSha256="1".repeat(64);
 f.request.mockResolvedValueOnce({...f.g,username:database+"_r"});
 const factory=makeStandalonePublicationRuntimeBinding(scope,runner,browserSha256,f.deps);
 await factory(scope);
 const input=f.open.mock.calls[0]![0];
 expect(input.publicationRuntime).toBe(true);
 expect(input.renewOnAuthorization).toBeUndefined();
 expect(await input.authorize()).toBe(true);
 expect(f.request.mock.calls[1]![2]).toEqual({publicationRuntime:true});
 f.request.mockResolvedValueOnce({ok:false});
 expect(await input.authorize()).toBe(false);
 expect(()=>makeStandalonePublicationRuntimeBinding({...scope,sourceVersion:0},runner,browserSha256,f.deps)).toThrow();
});

it("preserves the publication timeout classification through an unsuccessful relay startup",async()=>{
 const f=fixture();
 f.request.mockResolvedValueOnce({...f.g,username:database+"_r"});
 f.request.mockRejectedValueOnce(new PublicationRuntimeAuthorityTimeout());
 f.open.mockImplementationOnce(async input=>{try{await input.authorize();}catch{}throw Error("relay startup failed");});
 await expect(makeStandalonePublicationRuntimeBinding(scope,runner,"1".repeat(64),f.deps)(scope)).rejects.toBeInstanceOf(PublicationRuntimeAuthorityTimeout);
 expect(f.request.mock.calls[0]![2]).toEqual({publicationRuntime:true});
});
