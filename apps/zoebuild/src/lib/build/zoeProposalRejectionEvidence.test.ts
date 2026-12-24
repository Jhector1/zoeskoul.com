import {expect,it} from "vitest";
import {classifyZoeProposalRejection,readZoeProposalRejectionCategory,zoeEquivalentProposalPauseMessage} from "./zoeProposalRejectionEvidence";
it("reports the category of an actual rejected proposal without exposing its source",()=>{
  const observation={action:"propose-rejected",response:{reason:"DRAFT_ACTION_PARTIALLY_ACCEPTED",rejected:[{code:"EXISTING_SOURCE_NOT_FULLY_READ",path:"private-path"}],source:"secret"}};
  expect(classifyZoeProposalRejection(observation)).toBe("source-inspection");
  const message=zoeEquivalentProposalPauseMessage(classifyZoeProposalRejection(observation),0,0);
  expect(message).toContain("not been fully inspected");expect(message).toContain("No edited files are staged");expect(message).not.toContain("secret");expect(message).not.toContain("private-path");
});
it("keeps failure categories closed and accurately reports retained work",()=>{
  expect(classifyZoeProposalRejection({action:"propose-rejected",response:{reason:"PATCH_RANGE_MISMATCH"}})).toBe("patch-application");
  expect(classifyZoeProposalRejection({action:"candidate-build-rejected",response:{}})).toBe("compiler");
  expect(readZoeProposalRejectionCategory("secret")).toBeUndefined();
  expect(zoeEquivalentProposalPauseMessage(undefined,2,1)).toContain("2 draft file(s) are preserved. 1 completed image(s) are preserved.");
});
