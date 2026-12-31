import {intentExamples} from "./projectPrompts.fixture";
import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
const classifier=readFileSync(new URL("./zoeAssistantIntentService.ts",import.meta.url),"utf8");
describe("database proposal orchestration ownership",()=>{
 it("keeps model proposals before source handoff and out of the mutation journal",()=>{
  const start=classifier.indexOf("if(intent.databaseRecordProposal){");
  const end=classifier.indexOf('if(intent.action==="edit"||intent.action==="standalone_draft"',start);
  expect(start).toBeGreaterThan(classifier.indexOf("const intent = parseZoeSemanticIntent"));
  expect(end).toBeGreaterThan(start);
  const branch=classifier.slice(start,end);
  expect(branch).toContain("checkActionAuthority(true)");
  expect(branch).toContain("binding.grant.body.prompt.trim()!==prompt");
  expect(branch).toContain("execution.appendReply(databaseRecordProposalReply");
  expect(branch).not.toContain("commitDatabaseRecordCommand");
  expect(branch).not.toContain("return handoff(");
  expect(classifier.match(/execution\.commitDatabaseRecordCommand\(/g)).toHaveLength(1);
  expect(classifier.indexOf("if(isExplicitDatabaseRecordRequest(prompt)||isExplicitDatabaseRecordConfirmation(prompt)){")).toBeGreaterThan(0);
  expect(classifier.indexOf("if(isExplicitDatabaseRecordRequest(prompt)||isExplicitDatabaseRecordConfirmation(prompt)){")).toBeLessThan(classifier.indexOf("execution.commitDatabaseRecordCommand("));
  expect(branch).toContain("requestedEnvironment!==proposalEnvironment");
 });
 it("offers proposals only for saved, authorized database projects",()=>{
  expect(classifier).toContain("Boolean(mediaScope&&existingStandaloneApplication&&aiEditAllowed&&capabilityEvidence.databaseAuthoringAllowed)");
  expect(intentExamples).toContain("Never route a data-only record mutation to a source edit");
 });
});
