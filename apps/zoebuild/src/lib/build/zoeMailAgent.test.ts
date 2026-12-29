import {it,expect,vi} from "vitest";
import {runZoeProjectAgent,zoeProjectAgentResponseSchema} from "./zoeProjectAgentLoop";
it("offers proposal-only native forms behind the mail gate and hands a stable form ID to generation",async()=>{
 vi.stubEnv("ZOEMAIL_AI_ENABLED","0");
 try{
 expect(zoeProjectAgentResponseSchema().properties.kind.enum).not.toContain("mail_prepare");
 vi.stubEnv("ZOEMAIL_AI_ENABLED","1");vi.stubEnv("ZOEMAIL_GATEWAY_SECRET","x".repeat(50));
 const stop=Error("fixture stop");
 let followUp="";
 await expect(runZoeProjectAgent({
 workspace:{version:2,language:"web",nodes:[{id:"home",kind:"file",name:"index.tsx",parentId:null,content:"export default function Home(){return null}",createdAt:1,updatedAt:1}]} as import("@zoeskoul/learner-workspace/ide/types").WorkspaceStateV2,
 userRequest:"Add a native inquiry form",conversation:[],system:"Implement",
 project:{title:"Shop",stackId:"react-v1",sourceVersion:1,activePath:null},maxSteps:4,
 generate:async(request,step)=>{
 if(step){followUp=request.user;throw stop}
 return {text:JSON.stringify({kind:"mail_prepare",path:"form.save",query:JSON.stringify({title:"Homepage",kind:"inquiry",template:"{{message}}"}),prefix:"",offset:0,limit:0,summary:"",edits:[],patches:[],reads:[]})}
 }})).rejects.toThrow("fixture stop");
 expect(followUp).toMatch(/formId/);expect(followUp).toContain("requiresHumanReview");expect(followUp).not.toContain("x".repeat(50));
 }finally{vi.unstubAllEnvs()}
});
