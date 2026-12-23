import { describe, expect, it } from "vitest";
import { diagnoseZoeEditFailure } from "./zoeEditFailureDiagnostic";

describe("V12K10F safe edit failure diagnostics", () => {
  it("labels failures by bounded generation stage", () => {
    expect(diagnoseZoeEditFailure(new TypeError("secret"), "agent_inspection"))
      .toEqual({stage:"agent_inspection",reason:"SERVER_TYPE_FAILURE"});
    expect(diagnoseZoeEditFailure(new SyntaxError("private"), "proposal_validation"))
      .toEqual({stage:"proposal_validation",reason:"MODEL_RESPONSE_SYNTAX"});
  });

  it("distinguishes metering and agent response categories without untrusted messages", () => {
    const metering = Object.assign(new Error("Do not echo provider credentials"),
      {name:"ZoeBuildRequiredMeteringError"});
    const agent = Object.assign(new Error("Sensitive source contents"),
      {name:"ZoeProjectAgentError"});
    expect(diagnoseZoeEditFailure(metering,"transport_setup").reason)
      .toBe("BILLING_EXECUTION_FAILED");
    expect(diagnoseZoeEditFailure(agent,"agent_inspection").reason)
      .toBe("AGENT_RESPONSE_REJECTED");
  });

  it("reports only reviewed metering and agent failure codes", () => {
    const error = (name:string,code:string) => Object.assign(new Error("private data"),{name,code});
    expect(diagnoseZoeEditFailure(error("MeteredAiJsonError","AI_METERING_INPUT_CEILING_EXCEEDED"),"agent_inspection"))
      .toEqual({stage:"agent_inspection",reason:"BILLING_EXECUTION_FAILED",failureCode:"AI_METERING_INPUT_CEILING_EXCEEDED"});
    expect(diagnoseZoeEditFailure(error("ZoeProjectAgentError","AGENT_INSPECTION_INCOMPLETE"),"agent_inspection"))
      .toEqual({stage:"agent_inspection",reason:"AGENT_RESPONSE_REJECTED",failureCode:"AGENT_INSPECTION_INCOMPLETE"});
    expect(diagnoseZoeEditFailure(error("MeteredAiJsonError","PRIVATE_DATA"),"agent_inspection"))
      .toEqual({stage:"agent_inspection",reason:"BILLING_EXECUTION_FAILED"});
  });
  it("classifies provider failure causes without exposing error bodies",()=>{
    const make = (cause:Error)=>Object.assign(new Error("held",{cause}),
      {name:"MeteredAiJsonError",code:"AI_METERING_PROVIDER_OUTCOME_UNKNOWN"});
    expect(diagnoseZoeEditFailure(make(new Error("AI_JSON_RESPONSE_INCOMPLETE")),"agent_inspection"))
      .toMatchObject({providerFailure:"incomplete"});
    const result=diagnoseZoeEditFailure(make(new Error("OpenAI Responses API request failed (400): secret body")),"agent_inspection");
    expect(result).toMatchObject({providerFailure:"http_error",providerHttpStatus:400});
    expect(JSON.stringify(result)).not.toContain("secret body");
    expect(diagnoseZoeEditFailure(make(new Error("secret")),"agent_inspection"))
      .toMatchObject({providerFailure:"unknown"});
  });
  it("reports a settled incomplete response using only known reasons",()=>{
    const make=(incompleteReason:string)=>Object.assign(new Error("private",{cause:Object.assign(new Error("secret"),{incompleteReason})}),{name:"MeteredAiJsonError",code:"AI_METERING_INCOMPLETE_SETTLED"});
    expect(diagnoseZoeEditFailure(make("max_output_tokens"),"agent_inspection")).toMatchObject({providerFailure:"incomplete",incompleteReason:"max_output_tokens",failureCode:"AI_METERING_INCOMPLETE_SETTLED"});
    expect(diagnoseZoeEditFailure(make("private_value"),"agent_inspection")).toMatchObject({incompleteReason:"unknown"});
  });
  it("reports a settled ambiguous envelope as a response rejection",()=>{
    const cause=Object.assign(new Error("secret"),{rejectionReason:"ambiguous_output"});
    const error=Object.assign(new Error("private",{cause}),
      {name:"MeteredAiJsonError",code:"AI_METERING_RESPONSE_REJECTED_SETTLED"});
    expect(diagnoseZoeEditFailure(error,"agent_inspection")).toEqual({
      stage:"agent_inspection",reason:"BILLING_EXECUTION_FAILED",
      failureCode:"AI_METERING_RESPONSE_REJECTED_SETTLED",providerFailure:"ambiguous_output",
    });
  });
  it("does not echo error messages, stack traces or arbitrary exception names", () => {
    const secret = Object.assign(new Error("credential-sample-SHOULD_NOT_LEAK"),
      {name:"PrivateBackendError"});
    const result = diagnoseZoeEditFailure(secret,"agent_inspection");
    expect(result).toEqual({stage:"agent_inspection",reason:"UNKNOWN_GENERATION_FAILURE"});
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("SHOULD_NOT_LEAK");
    expect(serialized).not.toContain("PrivateBackendError");
    expect(serialized).not.toContain("stack");
  });
});


it("reports fixed stream failure codes without provider body or identity",()=>{
 const cause=Object.assign(new Error("AI_JSON_STREAM_READ_FAILED"),{evidence:{providerResponseId:"private-id"}});
 const error=Object.assign(new Error("held",{cause}),{name:"MeteredAiJsonError",code:"AI_METERING_PROVIDER_OUTCOME_UNKNOWN"});
 const result=diagnoseZoeEditFailure(error,"agent_inspection");
 expect(result).toMatchObject({providerFailure:"network",providerStreamFailure:"AI_JSON_STREAM_READ_FAILED"});
 expect(JSON.stringify(result)).not.toContain("private-id");
});

it("reports only sanitized count endpoint evidence",()=>{
  const make=(cause:Error)=>Object.assign(new Error("private",{cause}),{name:"MeteredAiJsonError",code:"AI_METERING_INPUT_COUNT_FAILED"});
  expect(diagnoseZoeEditFailure(make(new Error("AI_INPUT_COUNT_PROVIDER_FAILED_503")),"agent_inspection")).toMatchObject({providerFailure:"http_error",providerHttpStatus:503});
  expect(diagnoseZoeEditFailure(make(new Error("AI_INPUT_COUNT_TIMEOUT")),"agent_inspection")).toMatchObject({providerFailure:"timeout"});
  expect(diagnoseZoeEditFailure(make(new Error("private token")),"agent_inspection")).toMatchObject({providerFailure:"unknown"});
});
