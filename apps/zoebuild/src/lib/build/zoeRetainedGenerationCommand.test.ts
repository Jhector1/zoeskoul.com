import {describe,it,expect} from "vitest";
import {readRetainedGenerationTarget,requestRetainedGenerationReauthorization} from "./zoeRetainedGenerationCommand";
const target={executionId:"12345678-1234-4234-8234-123456789abe",operationId:"12345678-1234-4234-8234-123456789abc",sourceVersion:0};
describe("Retained generation owner command",()=>{
  it("accepts only the matching observed execution and revision",()=>{
    expect(readRetainedGenerationTarget(target,target.executionId,0)).toEqual(target);
    expect(readRetainedGenerationTarget(target,target.operationId,0)).toBeNull();
    expect(readRetainedGenerationTarget(target,target.executionId,1)).toBeNull();
    expect(readRetainedGenerationTarget({...target,sessionHash:"private"},target.executionId,0)).toBeNull();
  });
  it("submits only the original logical identity with explicit confirmation",async()=>{
    let calls=0;
    const send:typeof fetch=async(input,init)=>{calls++;expect(input).toBe("/api/build/projects/project/assistant/submissions");expect(init?.method).toBe("POST");expect(init?.credentials).toBe("same-origin");expect(JSON.parse(String(init?.body))).toEqual({command:"reauthorize",confirmed:true,...target});return Response.json({ok:true,receipt:{executionId:target.executionId,state:"reauthorized"}},{status:202});};
    expect(await requestRetainedGenerationReauthorization("project",target,send)).toBe("accepted");expect(calls).toBe(1);
  });
  it("never automatically resubmits an unknown outcome",async()=>{
    let calls=0;const send:typeof fetch=async()=>{calls++;throw Error("connection lost");};
    expect(await requestRetainedGenerationReauthorization("project",target,send)).toBe("unconfirmed");expect(calls).toBe(1);
  });
  it("distinguishes reconnect, changed authorization and unknown receipts",async()=>{
    const send=(status:number,body:unknown):typeof fetch=>async()=>Response.json(body,{status});
    expect(await requestRetainedGenerationReauthorization("project",target,send(401,{ok:false,code:"BUILD_AUTH_REQUIRED"}))).toBe("reconnect");
    expect(await requestRetainedGenerationReauthorization("project",target,send(403,{ok:false,code:"GENERATION_REAUTHORIZATION_REVOKED"}))).toBe("changed");
    expect(await requestRetainedGenerationReauthorization("project",target,send(202,{ok:true,receipt:{executionId:target.operationId,state:"reauthorized"}}))).toBe("unconfirmed");
  });
});
