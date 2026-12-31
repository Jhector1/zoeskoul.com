import {intentExamples} from "./projectPrompts.fixture";
import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {parseZoeSemanticIntent} from "./zoeSemanticIntent";

const intentRoute = readFileSync(new URL("./zoeAssistantIntentService.ts",import.meta.url),"utf8");

describe("Zoé exploratory conversation dispatch",()=>{
  it("teaches the semantic classifier exploratory versus committed work",()=>{
    expect(intentExamples).toContain("First decide conversationMode independently of action");
    expect(intentExamples).toContain("Politeness, phrasing as a question, domain, and wording do not decide intent");
    expect(intentRoute).not.toContain("For a store with no specified provider");
    expect(intentExamples).toContain("Do NOT launch the source-editing or inspection workflow");
    expect(intentExamples).toContain("not a keyword or punctuation rule");
    // The schema and parser must receive the same capability decisions.
    expect(intentRoute).toContain("responseJsonSchema: zoeSemanticIntentSchema(mediaEnabled,videoEnabled,videoPlacementEnabled,imageReferencePlacementEnabled,imageEnabled,creditMedia,agentImageGenerationAvailable,standaloneDraftAvailable,Boolean(mediaScope),databaseProposalAvailable,project.stackId===\"tanstack-start-v1\")");
    expect(intentRoute).toContain("parseZoeSemanticIntent(parseAiJsonText<unknown>(output.text),mediaEnabled,imageReferences,videoEnabled,videoPlacementEnabled,videoEvidence.map(v=>v.id),imageReferencePlacementEnabled,imageEnabled,creditMedia,agentImageGenerationAvailable,standaloneDraftAvailable,Boolean(mediaScope),databaseProposalAvailable,project.stackId===\"tanstack-start-v1\")");
  });
  it("allows normal conversation without any edit-agent dispatch",()=>{
    const mistaken={action:"edit",pagePath:"none",provider:"",reply:"",runtimeSupport:"not-applicable",conversationMode:"discuss"};
    expect(parseZoeSemanticIntent(mistaken).action).toBe("answer");
    expect(parseZoeSemanticIntent({...mistaken,conversationMode:"act"}).action).toBe("edit");
  });
  it("does not change authorizations or edited-file validation",()=>{
    expect(intentRoute).toContain("enforceSameOriginPost(req)");
    expect(intentRoute).toContain("requireZoeAiBillingOperationId");
    expect(intentRoute).toContain("project.sourceVersion !== baseVersion");
  });
});
