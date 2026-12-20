import {describe,it,expect,vi} from "vitest";
import {createHash} from "node:crypto";
import type {ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
vi.mock("./tanstackWorkerBuild.js",()=>({executeTanstackWorkerVerificationMigration:vi.fn()}));
import {dispatchScopedVerificationMigration,expectedCandidateMigrationHistory} from "./standaloneVerificationMigrationDispatch.js";
import {workerVerificationSnapshot} from "./tanstackWorkerRuntimePolicy.js";
import type {StandaloneVerificationExecutionScope} from "./standaloneDatabaseSandbox.js";
const request:ProductionBuildJobRequestV1={protocolVersion:1,operation:"production-build",buildProjectId:"project-1",sourceVersion:2,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files:[{path:"prisma/migrations/init/migration.sql",content:"SELECT 1;"}]};
const scope:StandaloneVerificationExecutionScope={ownerKey:"u:"+"a".repeat(64),projectId:request.buildProjectId,sourceVersion:2,environment:"verification",attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:workerVerificationSnapshot(request)};
const runner={workspaceRoot:"/tmp/workspaces",filesystemPolicy:"shared-group-v1",sandboxUser:"1000:0"};
const env={RUNNER_EXECUTION_POOL:"zoebuild",ZOEBUILD_GENERAL_WORKER_VERIFICATION:"1",ZOEBUILD_APP_DB_VERIFICATION_PILOT_SCOPE:`${scope.projectId}:2:${scope.attemptId}:${scope.snapshotSha256}`};
function fixture(){const request=vi.fn(async():Promise<unknown>=>({ok:true}));const execute=vi.fn(async()=>({state:"migration-complete" as const,projectId:scope.projectId,sourceVersion:scope.sourceVersion,attemptId:scope.attemptId,snapshotSha256:scope.snapshotSha256}));const authorize=vi.fn();return {request,execute,authorize,env};}
describe("Scoped migration dispatch",()=>{
 it("uses exact candidate SQL bytes and rejects duplicates",()=>{expect(expectedCandidateMigrationHistory(request)).toEqual([{name:"init",checksum:createHash("sha256").update("SELECT 1;").digest("hex")}]);expect(()=>expectedCandidateMigrationHistory({...request,files:[...request.files,...request.files]})).toThrow();});
 it("admits once, executes, then verifies history; no ordinary build receipt",async()=>{const f=fixture();const result=await dispatchScopedVerificationMigration(request,scope,runner,f);expect(result.state).toBe("migration-history-verified");expect(f.request).toHaveBeenNthCalledWith(1,scope.ownerKey,expect.objectContaining({action:"admit",history:expectedCandidateMigrationHistory(request)}));expect(f.request).toHaveBeenNthCalledWith(2,scope.ownerKey,expect.objectContaining({action:"complete"}));expect(f.execute).toHaveBeenCalledOnce();});
 it("denies wrong scope or signed dependencies before admission",async()=>{const f=fixture();await expect(dispatchScopedVerificationMigration(request,{...scope,snapshotSha256:"f".repeat(64)},runner,f)).rejects.toThrow();f.authorize.mockImplementationOnce(()=>{throw Error("invalid seal")});await expect(dispatchScopedVerificationMigration(request,scope,runner,f)).rejects.toThrow();expect(f.request).not.toHaveBeenCalled();});
 it("does not execute on duplicate claim or retry an interrupted migration",async()=>{const f=fixture();f.request.mockResolvedValueOnce({ok:false});await expect(dispatchScopedVerificationMigration(request,scope,runner,f)).rejects.toThrow();expect(f.execute).not.toHaveBeenCalled();f.execute.mockRejectedValueOnce(Error("interrupted"));await expect(dispatchScopedVerificationMigration(request,scope,runner,f)).rejects.toThrow();expect(f.execute).toHaveBeenCalledOnce();expect(f.request).toHaveBeenCalledTimes(2);});
 it("does not report success on mismatched receipt or denied history",async()=>{const f=fixture();f.execute.mockResolvedValueOnce({state:"migration-complete",projectId:"other",sourceVersion:2,attemptId:scope.attemptId,snapshotSha256:scope.snapshotSha256});await expect(dispatchScopedVerificationMigration(request,scope,runner,f)).rejects.toThrow();expect(f.request).toHaveBeenCalledOnce();f.request.mockResolvedValueOnce({ok:true}).mockResolvedValueOnce({ok:false});await expect(dispatchScopedVerificationMigration(request,scope,runner,f)).rejects.toThrow();});
 it("classifies a missing completion acknowledgement without replaying migration or leaking details",async()=>{
  for(const failed of [false,true]){
   const f=fixture();
   f.request.mockResolvedValueOnce({ok:true});
   if(failed)f.request.mockRejectedValueOnce(Error("private detail"));else f.request.mockResolvedValueOnce({ok:false});
   const log=vi.spyOn(console,"info").mockImplementation(()=>{});
   try{
    await expect(dispatchScopedVerificationMigration(request,scope,runner,f)).rejects.toThrow("APP_DATABASE_MIGRATION_COMPLETION_UNCONFIRMED");
    expect(f.execute).toHaveBeenCalledOnce();expect(f.request).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"outcome":"unconfirmed"'));
    expect(JSON.stringify(log.mock.calls)).not.toContain("private detail");
   }finally{log.mockRestore();}
  }
 });
});
