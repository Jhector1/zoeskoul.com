import {describe,expect,it} from "vitest";
import {generationEmailId,generationEmailOutcome,verifiedGenerationMailbox,generationMailboxSha256,validGenerationEmailRoot,type GenerationEmailRun} from "./zoeGenerationEmailPolicy";
const root="12345678-1234-4234-8234-123456789abc";
const run=(overrides:Partial<GenerationEmailRun>={}):GenerationEmailRun=>({id:root,status:"succeeded",errorCode:null,completedAt:new Date(1),lane:"execution",continuation:false,...overrides});
describe("generation email journal policy",()=>{
  it("never treats queue consumption as success",()=>{expect(generationEmailOutcome([run({lane:"queue"})])).toBeNull();});
  it("waits during queued admission and automatic recovery",()=>{
    expect(generationEmailOutcome([run({lane:"queue",status:"queued",completedAt:null,continuation:true})])).toBeNull();
    const prior=run({status:"failed",errorCode:"AGENT_EXECUTION_RECONSTRUCTED"});
    expect(generationEmailOutcome([prior])).toBeNull();
    expect(generationEmailOutcome([prior,run({id:"successor",status:"running",completedAt:null,continuation:true})])).toBeNull();
    expect(generationEmailOutcome([prior,run({id:"successor"})])).toBe("succeeded");
  });
  it("classifies exact terminal success, failure and stop",()=>{for(const status of ["succeeded","failed","canceled"] as const)expect(generationEmailOutcome([run({status})])).toBe(status);});
  it("handles pre-admission stop and terminal queue failure",()=>{
    expect(generationEmailOutcome([run({lane:"queue",status:"failed"})])).toBe("failed");
    expect(generationEmailOutcome([run({lane:"queue",status:"queued",completedAt:null}),run({lane:"stop",status:"canceled",errorCode:"AGENT_EXECUTION_STOP_REQUESTED"})])).toBe("canceled");
    expect(generationEmailOutcome([run({lane:"queue",status:"queued",completedAt:null})])).toBe("failed");
  });
  it("does not trust incomplete, retained or contradictory evidence",()=>{
    expect(generationEmailOutcome([run({completedAt:null})])).toBeNull();
    expect(generationEmailOutcome([run({continuation:true})])).toBeNull();
    expect(generationEmailOutcome([run(),run({id:"conflict",status:"failed"})])).toBeNull();
    expect(generationEmailOutcome([run({lane:"stop",status:"canceled",errorCode:"AGENT_EXECUTION_STOP_REQUESTED"})])).toBeNull();
  });
  it("binds consent to owner, project, operation and recovery root",()=>{
    const key=generationEmailId("u","p","op",root);
    expect(key).toMatch(/^[a-f0-9]{64}$/);expect(generationEmailId("u","p","op",root)).toBe(key);
    for(const args of [["other","p","op",root],["u","other","op",root],["u","p","other",root],["u","p","op","other"]] as const)expect(generationEmailId(args[0],args[1],args[2],args[3])).not.toBe(key);
    expect(validGenerationEmailRoot(root)).toBe(true);expect(validGenerationEmailRoot(root.toUpperCase())).toBe(false);
  });
  it("accepts only verified mailboxes and binds a changed address separately",()=>{
    const email="owner@example.com";
    expect(verifiedGenerationMailbox({email,emailVerified:null})).toBeNull();
    expect(verifiedGenerationMailbox({email:"bad\n@example.com",emailVerified:new Date()})).toBeNull();
    expect(verifiedGenerationMailbox({email,emailVerified:new Date()})).toBe(email);
    expect(generationMailboxSha256(email)).not.toBe(generationMailboxSha256("new@example.com"));
  });
});
