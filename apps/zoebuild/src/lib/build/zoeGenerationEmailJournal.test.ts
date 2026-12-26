import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
import {generationEmailId,generationMailboxSha256,type GenerationEmailRun} from "./zoeGenerationEmailPolicy";
const {send}=vi.hoisted(()=>({send:vi.fn()}));
vi.mock("./zoeGenerationCompletionEmail",()=>({sendZoeGenerationCompletionEmail:send}));
vi.mock("./initialBuildGenerationAuthority",()=>({INITIAL_GENERATION_KIND:"zoebuild-initial-generation-v1"}));
vi.mock("./zoeGenerationSubmissionJournal",()=>({GENERATION_SUBMISSION_KIND:"zoebuild-generation-submission-v1"}));
import {advanceDueGenerationEmails,generationEmailConsent} from "./zoeGenerationEmailJournal";
const userId="owner",projectId="project",root="12345678-1234-4234-8234-123456789abc",operationId=`zb:edit:${projectId}:${root}`,email="owner@example.com";
const id=generationEmailId(userId,projectId,operationId,root);
function fixture(){
  let state:string|null=null, outcome:string|null=null, address=email, verified=true, owner=true, active=true;
  let runs:GenerationEmailRun[]=[{id:root,lane:"execution",status:"succeeded",completedAt:new Date(),errorCode:null,continuation:false}];
  const sql:string[]=[];
  const row=()=>({id,buildProjectId:projectId,userId,operationId,rootExecutionId:root,queueRunId:null,recipientSha256:generationMailboxSha256(email),createdAt:new Date(),state});
  const tx={user:{findUnique:vi.fn(async()=>({email:address,emailVerified:verified?new Date():null}))},$queryRaw:vi.fn(async(s:TemplateStringsArray,..._v:unknown[])=>{
    const q=s.join("?");sql.push(q);
    if(q.includes('FOR UPDATE OF b'))return owner?[{id:projectId}]:[];
    if(q.includes('LIMIT 2 FOR UPDATE OF r'))return active?[{id:root,operationId,rootExecutionId:root,lane:"execution"}]:[];
    if(q.startsWith('SELECT state FROM'))return state?[{state}]:[];
    if(q.includes('AS continuation'))return runs;
    if(q.startsWith('SELECT id,"buildProjectId"'))return state==="pending"?[row()]:[];
    throw Error("unexpected query");
  }),$executeRaw:vi.fn(async(s:TemplateStringsArray,...values:unknown[])=>{
    const q=s.join("?");sql.push(q);
    if(q.startsWith('INSERT INTO')){if(!state)state="pending";return 1;}
    if(q.includes('SET state=\'dispatching\'')){if(state!=="pending")return 0;state="dispatching";outcome=String(values[0]);return 1;}
    if(q.includes('SET state=?')){state=String(values[0]);return 1;}
    if(q.includes('SET "nextCheckAt"'))return 1;
    if(q.includes("SET state='unknown'"))return 0;
    throw Error("unexpected update");
  })};
  const client={...tx,$transaction:async(cb:(t:typeof tx)=>Promise<unknown>)=>cb(tx)} as unknown as PrismaClient;
  return {client,sql,subscribe:()=>generationEmailConsent(client,{projectId,userId,executionId:root},true),read:()=>generationEmailConsent(client,{projectId,userId,executionId:root},false),state:()=>state,outcome:()=>outcome,setOwner:(v:boolean)=>{owner=v;},setAddress:(v:string)=>{address=v;},setVerified:(v:boolean)=>{verified=v;},setActive:(v:boolean)=>{active=v;},setRuns:(v:GenerationEmailRun[])=>{runs=v;}};
}
beforeEach(()=>{vi.stubEnv("ZOEBUILD_GENERATION_EMAIL_ENABLED","1");vi.stubEnv("BREVO_API_KEY","fixture-only");vi.stubEnv("BREVO_FROM_EMAIL","sender@example.com");send.mockReset().mockResolvedValue({delivered:true,provider:"brevo",messageId:"receipt"});});
afterEach(()=>vi.unstubAllEnvs());
describe("durable generation email",()=>{
  it("requires verified current owner consent and persists just one subscription",async()=>{
    const f=fixture();expect(await f.read()).toBe("available");expect(f.state()).toBeNull();expect(await f.subscribe()).toBe("subscribed");expect(await f.subscribe()).toBe("subscribed");expect(f.sql.filter(q=>q.startsWith("INSERT INTO"))).toHaveLength(1);expect(send).not.toHaveBeenCalled();
  });
  it("denies non-owner, unverified and already finished work",async()=>{const f=fixture();f.setOwner(false);expect(await f.subscribe()).toBe("unavailable");f.setOwner(true);f.setVerified(false);expect(await f.subscribe()).toBe("verify-email");f.setVerified(true);f.setActive(false);expect(await f.subscribe()).toBe("unavailable");expect(f.state()).toBeNull();});
  it("waits for the terminal recovery chain, sends once and stores acceptance",async()=>{
    const f=fixture();await f.subscribe();f.setRuns([{id:root,lane:"execution",status:"failed",completedAt:new Date(),errorCode:"AGENT_EXECUTION_RECONSTRUCTED",continuation:false}]);await advanceDueGenerationEmails(f.client);expect(send).not.toHaveBeenCalled();
    f.setRuns([{id:"successor",lane:"execution",status:"succeeded",completedAt:new Date(),errorCode:null,continuation:false}]);await advanceDueGenerationEmails(f.client);await advanceDueGenerationEmails(f.client);expect(send).toHaveBeenCalledTimes(1);expect(send).toHaveBeenCalledWith({verifiedEmail:email,projectId,outcome:"succeeded"});expect(f.state()).toBe("accepted");
  });
  it("never replays uncertain provider responses",async()=>{const f=fixture();await f.subscribe();send.mockRejectedValueOnce(Error("unknown"));await advanceDueGenerationEmails(f.client);await advanceDueGenerationEmails(f.client);expect(f.state()).toBe("unknown");expect(send).toHaveBeenCalledTimes(1);});
  it("skips changed recipients and revoked project ownership",async()=>{const f=fixture();await f.subscribe();f.setAddress("other@example.com");await advanceDueGenerationEmails(f.client);expect(f.state()).toBe("skipped");const g=fixture();await g.subscribe();g.setOwner(false);await advanceDueGenerationEmails(g.client);expect(g.state()).toBe("skipped");expect(send).not.toHaveBeenCalled();});
  it("leaves consent pending when the worker or sender is disabled",async()=>{const f=fixture();await f.subscribe();vi.stubEnv("ZOEBUILD_GENERATION_EMAIL_ENABLED","0");await advanceDueGenerationEmails(f.client);vi.stubEnv("ZOEBUILD_GENERATION_EMAIL_ENABLED","1");vi.stubEnv("BREVO_API_KEY","");await advanceDueGenerationEmails(f.client);expect(f.state()).toBe("pending");expect(send).not.toHaveBeenCalled();});
});
