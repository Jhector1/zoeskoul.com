import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
const read=(relative:string)=>readFileSync(new URL(relative,import.meta.url),"utf8");
describe("V12K3B frozen retry and safe old-attempt audit",()=>{
 it("saves the exact pre-request context but never the current prompt in journal",()=>{
  const code=read("./aiBrowserAttemptRecovery.ts");
  expect(code).toContain("conversation:readonly string[];");
  expect(code).toContain("conversation=validatedConversation(input.conversation)");
  expect(code).toContain("conversation:same.conversation===undefined?null");
  expect(code).toContain("AI_ATTEMPT_CONVERSATION_INVALID");
 });
 it("the browser reuses the frozen context and does not clear older uncertain identities",()=>{
  const code=read("./zoeFreshEditorSubmission.ts");
  expect(code).toContain("conversation:attempt.conversation");
  expect(code).toContain("attempt.conversation===null");
  expect(code).toContain("GENERATION_PREVIOUS_ATTEMPT_REVIEW_REQUIRED");
  expect(code).toContain("attempt.durableRepairScopeSha256!==scopeSha256");
  expect(code).toContain("completeAiBrowserAttempt({storage,projectId,id:executionId}");
 });
 it("read-only status queries only owner-scoped canonical ledger identities",()=>{
  const code=read("../../app/api/build/projects/[buildProjectId]/assistant/attempt-status/route.ts");
  expect(code).toContain("requireAuthority:true");
  expect(code).toContain("getBuildProjectCommand({access,buildProjectId");
  expect(code).toContain("userId:access.userId,idempotencyKey:{in:keys}");
  expect(code).toContain("prisma.aiCreditReservation.findMany");
  expect(code).not.toContain("updateMany(");
  expect(code).not.toContain("settleAiCredits");
  expect(code).not.toContain("completeAiBrowserAttempt");
  expect(code).toContain('"unrecorded"');
  expect(code).toContain('generationReservationKey(access.userId,base');
  expect(code).toContain('Array.from({length:12}');
  expect(code).toContain('"free_generation"');
  expect(code).toContain('take:keys.length');
  expect(code).toContain('recoverableResult:{select:{expiresAt:true}}');
  expect(code).not.toContain('ciphertext:');
 });
});
