import {expect,it,vi} from "vitest";
import {hostedPublicationFailureCode,hostedControlFailureClass,observeHostedRuntimeSubstage} from "./hostedPublicationFailureEvidence";
it("retains the existing safe publication classification and rejects arbitrary error text",()=>{
  expect(hostedPublicationFailureCode(new Error("FENCED_OPERATION_PENDING"))).toBe("FENCED_OPERATION_PENDING");
  expect(hostedPublicationFailureCode(new Error("private secret"))).toBe("HOSTED_RUNTIME_CAUSE_UNCONFIRMED");
  expect(hostedControlFailureClass("private text\nPRODUCTION_CONTROL_FAILED=FenceError\n")).toBe("FenceError");
  expect(hostedControlFailureClass("PRODUCTION_CONTROL_FAILED=PrivateSecret\n")).toBeUndefined();
  expect(hostedControlFailureClass("PRODUCTION_CONTROL_FAILED=FenceError\nPRODUCTION_CONTROL_FAILED=ValueError\n")).toBeUndefined();
});
it("logs the failed substage and preserves the original exception and call count",async()=>{
  const warn=vi.spyOn(console,"warn").mockImplementation(()=>{}),error=new Error("private secret"),run=vi.fn(async()=>{throw error;});
  try{
    await expect(observeHostedRuntimeSubstage("project-1","operation-1","admission",run)).rejects.toBe(error);
    expect(run).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[ZOE-HOSTED-RUNTIME-SUBSTAGE-FAILURE]",{projectId:"project-1",operationId:"operation-1",stage:"admission",code:"HOSTED_RUNTIME_CAUSE_UNCONFIRMED"});
  }finally{warn.mockRestore();}
});
