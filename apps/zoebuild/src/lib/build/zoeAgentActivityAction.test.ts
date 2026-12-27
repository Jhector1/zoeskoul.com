import {describe,it,expect} from "vitest";
import {readZoeProjectAgentActivityAction,zoeProjectAgentResponseSchema} from "./zoeProjectAgentLoop";
const action=(kind:string)=>({kind,path:"",query:"",prefix:"",offset:0,limit:0,summary:"",edits:[],patches:[],reads:[]});
describe("model action progress",()=>{
  it("labels all actual supported actions using the shared parser",()=>{
    for(const kind of zoeProjectAgentResponseSchema(true,true,true).properties.kind.enum)expect(readZoeProjectAgentActivityAction(JSON.stringify(action(kind)),true,true,true)).toEqual({action:kind});
  });
  it("freezes the public progress response contract independently of existing task schemas",()=>{
    const legacy=zoeProjectAgentResponseSchema(true,true,true);
    expect(Object.hasOwn(legacy.properties,"publicUpdate")).toBe(false);
    const modern=zoeProjectAgentResponseSchema(true,true,true,true);
    expect(modern.required.includes("publicUpdate")).toBe(true);
    const response=JSON.stringify({...action("patch"),publicUpdate:"I am adding email validation to the form."});
    expect(readZoeProjectAgentActivityAction(response,true,true,true)).toBeUndefined();
    expect(readZoeProjectAgentActivityAction(response,true,true,true,true)).toEqual({action:"patch",publicUpdate:"I am adding email validation to the form."});
    expect(readZoeProjectAgentActivityAction(JSON.stringify({...action("patch"),publicUpdate:"x".repeat(401)}),true,true,true,true)).toEqual({action:"patch"});
    expect(readZoeProjectAgentActivityAction(JSON.stringify(action("patch")),true,true,true,true)).toEqual({action:"patch"});
    expect(readZoeProjectAgentActivityAction(JSON.stringify({...action("patch"),publicUpdate:'{"kind":"stage","edits":[]}'}),true,true,true,true)).toEqual({action:"patch"});
  });
  it("offers Shopify discovery only when the checkpointed port is admitted",()=>{expect(zoeProjectAgentResponseSchema(true,true,true,true).properties.kind.enum).not.toContain("shopify_discover");expect(zoeProjectAgentResponseSchema(true,true,true,true,true).properties.kind.enum).toContain("shopify_discover");expect(readZoeProjectAgentActivityAction(JSON.stringify(action("shopify_discover")),true,true,true)).toBeUndefined();expect(readZoeProjectAgentActivityAction(JSON.stringify(action("shopify_discover")),true,true,true,false,true)).toEqual({action:"shopify_discover"});});
  it("does not publish unaccepted page plan commentary",()=>{
    const response=JSON.stringify({...action("page_plan"),query:'["/","/menu","/visit"]',publicUpdate:"I am building three pages."});
    expect(readZoeProjectAgentActivityAction(response,false,false,false,true,false,false,true)).toEqual({action:"page_plan"});
  });
  it("does not label malformed or unavailable tool requests",()=>{
    for(const value of ["not json",JSON.stringify({...action("inspect"),extra:"ignored"}),JSON.stringify({...action("read"),path:7}),JSON.stringify(action("media_generate")),JSON.stringify(action("functional_plan"))])expect(readZoeProjectAgentActivityAction(value,false,false,false)).toBeUndefined();
  });
});
