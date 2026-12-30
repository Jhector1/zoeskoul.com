import {describe,expect,it} from "vitest";
import {hasMailUnsubscribeLink,mailDesignStarter,mailUnsubscribeToken,reviewProposal,parseMailAiRequest,mailDesignLimits} from "./sdk";
describe("canonical campaign review contract",()=>{
  it("provides an editable starter with a clickable opt-out marker",()=>{
    expect(mailDesignStarter.source).toContain('href="'+mailUnsubscribeToken+'"');
    expect(hasMailUnsubscribeLink('<a href="'+mailUnsubscribeToken+'">Unsubscribe</a>', 'Unsubscribe ['+mailUnsubscribeToken+']')).toBe(true);
  });
  it("does not accept plain text or a token outside an actual anchor",()=>{
    for(const html of [mailUnsubscribeToken,'<span href="'+mailUnsubscribeToken+'">Unsubscribe</span>','<a data-href="'+mailUnsubscribeToken+'">Unsubscribe</a>','<a href="https://example.org/'+mailUnsubscribeToken+'">Unsubscribe</a>'])expect(hasMailUnsubscribeLink(html,mailUnsubscribeToken)).toBe(false);
    expect(hasMailUnsubscribeLink('<a href="'+mailUnsubscribeToken+'">Unsubscribe</a>', 'No opt out')).toBe(false);
  });
  it("lets a chat request a draft revision but not grant an authority or send",()=>{
    expect(reviewProposal("design.ai",{prompt:"Use the existing brand",subject:"Summer"}).action).toBe("design.ai");
    for(const fields of [{prompt:"Draft",tenantId:"other"},{prompt:"Draft",password:"secret"},{prompt:"Draft",send:true}])expect(()=>reviewProposal("design.ai",fields)).toThrow("INVALID_REQUEST");
  });
});

const identity={userId:"owner",authority:{epoch:"fixture",expiresAt:1}};
const request={projectId:"project",identity,requestId:"a".repeat(36),prompt:"Revise the header",plan:false,...mailDesignStarter,media:[]};
it("shares a strict request projection without provider tokens",()=>{
 expect(parseMailAiRequest(request)).toEqual(request);
 expect(parseMailAiRequest({projectId:request.projectId,identity,requestId:request.requestId,prompt:request.prompt,plan:true}).plan).toBe(true);
 for(const invalid of [{...request,tenantId:"other"},{...request,identity:{...identity,keycloakIdToken:"secret"}},{...request,prompt:" "},{...request,source:"a".repeat(mailDesignLimits.source+1)},{...request,media:[{id:"a",name:"private",url:"http://127.0.0.1/"}]},{...request,plan:true}])expect(()=>parseMailAiRequest(invalid)).toThrow("INVALID_REQUEST");
});
