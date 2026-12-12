import {describe,it,expect} from "vitest";
import {makeZoeChatInteraction,readZoeChatInteraction,parseZoeClarificationChoices} from "./zoeChatInteraction";
import {parseZoeSemanticIntent} from "./zoeSemanticIntent";
describe("project-bound conversation interactions",()=>{
 const connector={type:"connector",connectorIds:["shopify","future_provider"],projectId:"project_a",executionId:"12345678-1234-4234-8234-123456789abc"} as const;
 it("round trips only the scoped presentation envelope",()=>{
   const text=makeZoeChatInteraction(connector);
   expect(readZoeChatInteraction("assistant",text,"project_a")).toEqual(connector);
   expect(readZoeChatInteraction("user",text,"project_a")).toBeNull();
   expect(readZoeChatInteraction("assistant",text,"project_b")).toBeNull();
   expect(readZoeChatInteraction("assistant",text+" extra","project_a")).toBeNull();
 });
 it("rejects malformed connector IDs, URLs, actions and malformed choices",()=>{
   for(const change of [{connectorIds:["https://example.org"]},{connectorIds:["shopify","shopify"]},{connectorIds:[]},{executionId:"wrong"},{action:"connect"},{secret:"secret"}])
     expect(readZoeChatInteraction("assistant","[zoe-interaction-v1] "+JSON.stringify({...connector,...change}),"project_a")).toBeNull();
   for(const v of [["same","same"],[""],["line\nbreak"],Array(5).fill("x"),[{}]])expect(parseZoeClarificationChoices(v)).toBeNull();
 });
 it("allows model-selected reply options only for a clarification",()=>{
   const intent={action:"clarify",pagePath:"none",provider:"",reply:"Which backend?",conversationMode:"act",clarificationChoices:["Use Shopify","Use my own database"]};
   expect(parseZoeSemanticIntent(intent).clarificationChoices).toEqual(intent.clarificationChoices);
   expect(()=>parseZoeSemanticIntent({...intent,action:"edit"})).toThrow();
   expect(()=>parseZoeSemanticIntent({...intent,clarificationChoices:["one"]})).toThrow();
 });
});
