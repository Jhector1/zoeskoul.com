import {expect,it,vi} from "vitest";
import {hostedPublicationFailureCode,hostedControlFailureClass,hostedControlFailureFenceCode,observeHostedRuntimeSubstage} from "./hostedPublicationFailureEvidence";
it("retains the existing safe publication classification and rejects arbitrary error text",()=>{
  expect(hostedPublicationFailureCode(new Error("FENCED_OPERATION_PENDING"))).toBe("FENCED_OPERATION_PENDING");
  expect(hostedPublicationFailureCode(new Error("HOSTING_RESOURCE_BUDGET_EXHAUSTED"))).toBe("HOSTING_RESOURCE_BUDGET_EXHAUSTED");
  expect(hostedPublicationFailureCode(new Error("private secret"))).toBe("HOSTED_RUNTIME_CAUSE_UNCONFIRMED");
  expect(hostedPublicationFailureCode(Object.assign(new Error("Private publishing control failed"),{controllerFenceCode:"HOSTING_RESOURCE_BUDGET_EXHAUSTED"}))).toBe("HOSTING_RESOURCE_BUDGET_EXHAUSTED");
  expect(hostedPublicationFailureCode(Object.assign(new Error("private"),{controllerFenceCode:"contains secret text"}))).toBe("HOSTED_RUNTIME_CAUSE_UNCONFIRMED");
  expect(hostedControlFailureClass("private text\nPRODUCTION_CONTROL_FAILED=FenceError\n")).toBe("FenceError");
  expect(hostedControlFailureClass("PRODUCTION_CONTROL_FAILED=PrivateSecret\n")).toBeUndefined();
  expect(hostedControlFailureClass("PRODUCTION_CONTROL_FAILED=FenceError\nPRODUCTION_CONTROL_FAILED=ValueError\n")).toBeUndefined();
  expect(hostedControlFailureFenceCode("PRODUCTION_CONTROL_FAILED=FenceError\nPRODUCTION_CONTROL_FENCE_CODE=HOSTING_RESOURCE_MEMORY_HEADROOM\n")).toBe("HOSTING_RESOURCE_MEMORY_HEADROOM");
  expect(hostedControlFailureFenceCode("PRODUCTION_CONTROL_FAILED=ValueError\nPRODUCTION_CONTROL_FENCE_CODE=HOSTING_RESOURCE_MEMORY_HEADROOM\n")).toBeUndefined();
  expect(hostedControlFailureFenceCode("PRODUCTION_CONTROL_FAILED=FenceError\nPRODUCTION_CONTROL_FENCE_CODE=private value\n")).toBeUndefined();
  expect(hostedControlFailureFenceCode("PRODUCTION_CONTROL_FAILED=FenceError\nPRODUCTION_CONTROL_FENCE_CODE=HOSTING_RESOURCE_MEMORY_HEADROOM\nPRODUCTION_CONTROL_FENCE_CODE=HOSTING_RESOURCE_BUDGET_EXHAUSTED\n")).toBeUndefined();
});
it("logs the failed substage and preserves the original exception and call count",async()=>{
  const warn=vi.spyOn(console,"warn").mockImplementation(()=>{}),error=new Error("private secret"),run=vi.fn(async()=>{throw error;});
  try{
    await expect(observeHostedRuntimeSubstage("project-1","operation-1","admission",run)).rejects.toBe(error);
    expect(run).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[ZOE-HOSTED-RUNTIME-SUBSTAGE-FAILURE]",{projectId:"project-1",operationId:"operation-1",stage:"admission",code:"HOSTED_RUNTIME_CAUSE_UNCONFIRMED"});
  }finally{warn.mockRestore();}
});
it("propagates an exact sanitized controller fence code through the substage log",async()=>{
  const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
  const error=Object.assign(new Error("Private publishing control failed"),{controllerFenceCode:"HOSTING_RESOURCE_BUDGET_EXHAUSTED"});
  try{
    await expect(observeHostedRuntimeSubstage("project-1","operation-1","runtime-preparation",async()=>{throw error;})).rejects.toBe(error);
    expect(warn).toHaveBeenCalledWith("[ZOE-HOSTED-RUNTIME-SUBSTAGE-FAILURE]",{projectId:"project-1",operationId:"operation-1",stage:"runtime-preparation",code:"HOSTING_RESOURCE_BUDGET_EXHAUSTED"});
  }finally{warn.mockRestore();}
});
