import {expect,it,vi} from "vitest";
import type {Prisma} from "@zoeskoul/db";
import {agentCommitChatTurnId,agentCommitEditsDigest,assertAgentCommitScope,lockAgentCommitExecution,recordAgentCommitOutcome} from "./zoeAgentCommitOutcome";
const one={path:"a.ts",content:"one",beforeSha256:"a".repeat(64),create:false},two={path:"b.ts",content:"two",beforeSha256:"b".repeat(64),create:true};
it("binds all approved bytes and base checksums without depending on edit order",()=>{
  expect(agentCommitEditsDigest([one,two])).toBe(agentCommitEditsDigest([two,one]));
  for(const modified of [{...one,content:"changed"},{...one,beforeSha256:"c".repeat(64)},{...one,create:true}])expect(agentCommitEditsDigest([modified,two])).not.toBe(agentCommitEditsDigest([one,two]));
  expect(agentCommitEditsDigest([one,one])).toBeNull();expect(agentCommitEditsDigest([{...one,beforeSha256:"invalid"}])).toBeNull();
});
it("binds the exact scope and refuses an unrecorded or stale transaction outcome",async()=>{
  const commit={ownerId:"owner1",buildProjectId:"project1",operationId:"zb:edit:project1:fixture",baseVersion:2,editsSha256:"a".repeat(64),checkpointContentSha256:"b".repeat(64),nativeMediaApplied:true};
  assertAgentCommitScope(commit,commit);expect(()=>assertAgentCommitScope(commit,{...commit,ownerId:"other"})).toThrow("AGENT_CHECKPOINT_CONFLICT");
  const execute=vi.fn().mockResolvedValueOnce(1).mockResolvedValue(0);const create=vi.fn().mockResolvedValue({});const tx={$executeRaw:execute,zoeBuildChatMessage:{create}} as unknown as Prisma.TransactionClient;
  await expect(recordAgentCommitOutcome(tx,commit,3)).resolves.toBeUndefined();
  await expect(recordAgentCommitOutcome(tx,commit,3)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
  await expect(recordAgentCommitOutcome(tx,commit,4)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
  expect(execute).toHaveBeenCalledTimes(2);
  expect(create).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledWith({data:{buildProjectId:commit.buildProjectId,savedVersion:3,clientTurnId:agentCommitChatTurnId(commit),role:"assistant",createdAt:expect.any(Date),text:expect.stringContaining("Verified changes saved as version 3")}});
  expect(agentCommitChatTurnId(commit)).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-8[a-f0-9]{3}-[a-f0-9]{12}$/);
  expect(agentCommitChatTurnId({...commit,operationId:"other"})).not.toBe(agentCommitChatTurnId(commit));
  expect(agentCommitChatTurnId({...commit,ownerId:"other"})).not.toBe(agentCommitChatTurnId(commit));
  const statement=(execute.mock.calls[0]?.[0] as readonly string[]).join("?");
  expect(statement).toContain('"stagedFileCount"=0');
  expect(statement).toContain("ciphertext=''");
});

it("does not swallow a chat insert failure inside the source transaction",async()=>{
  const commit={ownerId:"owner1",buildProjectId:"project1",operationId:"zb:edit:project1:fixture",baseVersion:2,editsSha256:"a".repeat(64),checkpointContentSha256:"b".repeat(64),nativeMediaApplied:false};
  const create=vi.fn().mockRejectedValue(Error("CHAT_WRITE_FAILED"));
  const tx={$executeRaw:vi.fn().mockResolvedValue(1),zoeBuildChatMessage:{create}} as unknown as Prisma.TransactionClient;
  await expect(recordAgentCommitOutcome(tx,commit,3)).rejects.toThrow("CHAT_WRITE_FAILED");
});

const fenced={ownerId:"owner1",buildProjectId:"project1",operationId:"zb:edit:project1:fixture",baseVersion:2,editsSha256:"a".repeat(64),checkpointContentSha256:"b".repeat(64),nativeMediaApplied:false,executionId:"10372f53-65e6-4ba8-883d-000000000001"};
it("locks project then the exact active execution; rejects Stop and mismatched claims",async()=>{
  const query=vi.fn().mockResolvedValueOnce([{id:"project1"}]).mockResolvedValueOnce([{errorCode:null}]);
  const tx={$queryRaw:query} as unknown as Prisma.TransactionClient;
  await lockAgentCommitExecution(tx,fenced);
  expect(query).toHaveBeenCalledTimes(2);
  expect((query.mock.calls[0]![0] as readonly string[]).join("?")).toContain("FOR UPDATE OF b,c");
  expect((query.mock.calls[1]![0] as readonly string[]).join("?")).toContain("FOR UPDATE OF r");
  expect(query.mock.calls[1]).toEqual(expect.arrayContaining([fenced.executionId,fenced.operationId,fenced.ownerId,String(fenced.baseVersion)]));
  for(const rows of [[],[{errorCode:"unexpected"}],[{errorCode:"AGENT_EXECUTION_STOP_REQUESTED"}]]){
    query.mockReset().mockResolvedValueOnce([{id:"project1"}]).mockResolvedValueOnce(rows);
    await expect(lockAgentCommitExecution(tx,fenced)).rejects.toThrow(rows[0]?.errorCode==="AGENT_EXECUTION_STOP_REQUESTED"?"AGENT_EXECUTION_STOPPED":"AGENT_EXECUTION_SCOPE_CHANGED");
  }
  query.mockReset();await expect(lockAgentCommitExecution(tx,{...fenced,executionId:""})).rejects.toThrow("AGENT_EXECUTION_SCOPE_CHANGED");expect(query).not.toHaveBeenCalled();
  const {executionId,...manual}=fenced;await lockAgentCommitExecution(tx,manual);expect(query).not.toHaveBeenCalled();
});
it("requires exact final execution transition after writing checkpoint and chat",async()=>{
  const execute=vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(1);const create=vi.fn().mockResolvedValue({});
  const tx={$executeRaw:execute,zoeBuildChatMessage:{create}} as unknown as Prisma.TransactionClient;
  await recordAgentCommitOutcome(tx,fenced,3);
  expect(execute).toHaveBeenCalledTimes(2);
  expect((execute.mock.calls[1]![0] as readonly string[]).join("?")).toContain('r."errorCode" IS NULL');
  expect(create.mock.invocationCallOrder[0]).toBeLessThan(execute.mock.invocationCallOrder[1]!);
  execute.mockReset().mockResolvedValueOnce(1).mockResolvedValueOnce(0);
  await expect(recordAgentCommitOutcome(tx,fenced,3)).rejects.toThrow("AGENT_EXECUTION_SCOPE_CHANGED");
  execute.mockReset().mockResolvedValue(1);create.mockRejectedValueOnce(Error("CHAT_WRITE_FAILED"));
  await expect(recordAgentCommitOutcome(tx,fenced,3)).rejects.toThrow("CHAT_WRITE_FAILED");expect(execute).toHaveBeenCalledTimes(1);
});

it("keeps the failed browser check in the same transaction as the revision and warning message",async()=>{
  const {SOURCE_VERIFICATION_POLICY,missingPassiveResource}=await import("@zoeskoul/build-executor-contracts");
  const {sourceVerificationRecord}=await import("./zoeVerifiedCandidateEvidence");
  const {readZoeGenerationCommit}=await import("./zoeGenerationContinuation");
  const artifactSha256="c".repeat(64);
  const verification=sourceVerificationRecord({state:"passed",reason:"runner-passed",outcome:"saved-with-warnings",
    verificationId:"attempt",capacitySource:null,sourceVersion:2,artifactSha256,snapshotSha256:"d".repeat(64),browser:"smoke-failed",
    runtimeSmoke:{state:"failed",artifactSha256,stage:"browser",browserDiagnostic:"BROWSER_RESOURCE_UNAVAILABLE",
      browserQuality:{policy:SOURCE_VERIFICATION_POLICY,homeStatus:200,healthStatus:200,verifiedClientAssets:2,
        complete:false,missing:[missingPassiveResource("media/older.jpg","missing-source-asset")!]}}});
  const {revisionVerificationSummary}=await import("./zoeVerifiedCandidateEvidence");
  expect(revisionVerificationSummary({zoeSourceVerification:verification},3)).toMatchObject({outcome:"saved-with-warnings",missing:["/media/older.jpg"]});
  expect(revisionVerificationSummary({zoeSourceVerification:verification},4)).toBeUndefined();
  const execute=vi.fn().mockResolvedValue(1),create=vi.fn().mockResolvedValue({});
  const tx={$executeRaw:execute,zoeBuildChatMessage:{create}} as unknown as Prisma.TransactionClient;
  await recordAgentCommitOutcome(tx,{...fenced,executionId:undefined,verification},3);
  expect(JSON.parse(execute.mock.calls[0]![1])).toMatchObject({sourceVersion:3,verification:JSON.parse(JSON.stringify(verification))});
  expect(create.mock.calls[0]![0].data.text).toContain("/media/older.jpg");
  const response=readZoeGenerationCommit({sourceVersion:3,baseVersion:2,verification,productionBuild:"passed",chatReceiptStored:true});
  expect(readZoeGenerationCommit(response)?.outcome).toBe("saved-with-warnings");
});
