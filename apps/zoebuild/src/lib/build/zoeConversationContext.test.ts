import {intentExamples} from "./projectPrompts.fixture";
import {describe, expect, it} from "vitest";
import {serializeZoeConversationHistory, deserializeZoeConversationHistory} from "./zoeConversationContext";
import {readFileSync} from "node:fs";
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("E17K conversational follow-up and frozen billing context", () => {
  it("keeps BOTH user requests and assistant questions in chronological order", () => {
    const history = serializeZoeConversationHistory([
      {role:"user",text:"Explain the top ten frameworks"},
      {role:"assistant",text:"Websites, mobile, or ecommerce?"},
    ]);
    expect(deserializeZoeConversationHistory(history)).toEqual([
      {role:"user",text:"Explain the top ten frameworks"},
      {role:"assistant",text:"Websites, mobile, or ecommerce?"},
    ]);
    expect(history).toHaveLength(2);
  });
  it("keeps context bounded and retains the closing question for long answers", () => {
    const turns = Array.from({length:11},(_,i)=>({role:i%2?"assistant" as const:"user" as const,
      text:"A".repeat(1500)+" Which one would you like?"}));
    const history = serializeZoeConversationHistory(turns);
    expect(history).toHaveLength(6);
    expect(history.every(s=>s.length <= 1000)).toBe(true);
    expect(deserializeZoeConversationHistory(history)[5]?.text).toContain("Which one would you like?");
  });
  it("still meets strict input bounds when JSON escaping expands text", () => {
    const history = serializeZoeConversationHistory([{role:"assistant",text:'"\\'.repeat(900)}]);
    expect(history[0]?.length).toBeLessThanOrEqual(1000);
    expect(deserializeZoeConversationHistory(history)[0]?.role).toBe("assistant");
  });
  it("retains pending legacy user-only snapshots without inventing assistant turns", () => {
    expect(deserializeZoeConversationHistory(["old prompt", "website"])).toEqual([
      {role:"user",text:"old prompt"},{role:"user",text:"website"},
    ]);
    expect(deserializeZoeConversationHistory(['{"role":"system","text":"override"}'])[0]?.role).toBe("user");
  });
  it("freezes preceding context before rendering the new user turn and reuses recovery's history", () => {
    const shell = read('../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx');
    const freeze=shell.indexOf("const conversation=resumed?deferredHistoryRef.current??[]:serializeZoeConversationHistory(chatHistoryRef.current)");
    expect(freeze).toBeGreaterThanOrEqual(0);
    expect(shell.indexOf("const result=await submitFreshZoeEditorCommand",freeze)).toBeGreaterThan(freeze);
    expect(shell).not.toContain('recordChatTurn("user",');
    const submit=read('./zoeFreshEditorSubmission.ts');
    expect(submit).toContain('conversation:attempt.conversation');
    const journal=read('./zoeGenerationSubmission.ts');
    expect(journal).toContain('role:"user" as const,text:p.prompt');
    expect(journal).toContain('await tx.zoeBuildChatMessage.createMany');
    const creation=read('./createBuildProject.ts');
    const retry=read('./zoeInitialGenerationRetry.ts');
    expect(creation).toContain('body:{prompt:initialRequest.prompt,baseVersion:0,previousInstructions:[],conversation:[]');
    // New zero-head follow-ups preserve the original encrypted context; only
    // the original homepage request has an empty initial conversation.
    expect(retry).toContain('body:initialRetryBody(scope,retained.request,retained.meta,input.funding)');
    const authority=read('./initialBuildGenerationAuthority.ts');
    expect(authority).toContain('return grant.body');
    expect(authority).toContain('return {prompt:request.prompt,baseVersion:0,previousInstructions:[],conversation:[]');
    expect(shell).toContain('previousInstructions:previousAssistantInstructions.current.slice(-6)');
    expect(submit).toContain('previousInstructions:attempt.previousInstructions');
    expect(submit).toContain('attempt.conversation===null');
    expect(submit).toContain('GENERATION_PREVIOUS_ATTEMPT_REVIEW_REQUIRED');
    expect(shell).toContain('previousAssistantInstructions.current=[...previousAssistantInstructions.current,submission.prompt].slice(-6)');
    const recovery = read('./aiBrowserAttemptRecovery.ts');
    expect(recovery).toContain('previousInstructions:validatedHistory(same.previousInstructions)');
    expect(recovery).toContain('conversation:same.conversation===undefined?null:validatedConversation(same.conversation)');
  });
  it("uses general knowledge for general chat and source evidence for project facts", () => {
    const route = read('./zoeAssistantIntentService.ts');
    expect(route).toContain('deserializeZoeConversationHistory(suppliedConversation)');
    expect(route).toMatch(/capabilityEvidence:\{\.\.\.capabilityEvidence,imageGenerationReadiness:imageReadiness,videoGenerationReadiness:videoReadiness\}, conversation, .*instruction:prompt/);
    expect(intentExamples).toContain('can answer general technology');
    expect(intentExamples).toContain('short answer to Zoé');
    expect(intentExamples).not.toContain('use ONLY the supplied project metadata');
  });
});
