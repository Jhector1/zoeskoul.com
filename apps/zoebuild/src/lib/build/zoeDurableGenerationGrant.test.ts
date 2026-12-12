import {describe,it,expect,vi} from "vitest";
vi.mock("server-only",()=>({}));
import {bindDurableGenerationRequest,durableGenerationBinding,openGenerationGrant,sealGenerationGrant,validGenerationGrant,GENERATION_GRANT_TTL,type GenerationGrant,type GenerationScope} from "./zoeDurableGenerationGrant";
const scope:GenerationScope={rowId:"queue-fixture",userId:"owner",projectId:"project_1",operationId:"zb:edit:project_1:12345678-1234-4234-8234-123456789abc",sourceVersion:0};
const grant:GenerationGrant={sessionHash:"a".repeat(64),funding:"paid",expiresAt:Date.now()+10000,recoveries:0,route:"intent",body:{prompt:"make site",baseVersion:0,initialGeneration:true,conversation:[],previousInstructions:[],autoContinue:true,autoApplyVerified:true}};
const ring={activeKeyId:"v1" as const,keys:{v1:Buffer.alloc(32,7)}};
describe("sealed generation continuation",()=>{
 it("uses an independent bounded generation authorization deadline",()=>{expect(GENERATION_GRANT_TTL).toBe(7*24*60*60*1000);});
 it("round trips the exact task without leaking prompt or session hash",()=>{const sealed=sealGenerationGrant(scope,grant,ring);expect(openGenerationGrant(scope,sealed,ring)).toEqual(grant);expect(JSON.stringify(sealed)).not.toContain(grant.sessionHash);expect(JSON.stringify(sealed)).not.toContain("make site");});
 it("denies a changed owner, project, operation, epoch, version, key or ciphertext",()=>{const sealed=sealGenerationGrant(scope,grant,ring);for(const changed of [{...scope,userId:"other"},{...scope,projectId:"other"},{...scope,rowId:"other"},{...scope,sourceVersion:1},{...scope,operationId:scope.operationId.replace("9abc","9abd")}])expect(()=>openGenerationGrant(changed,sealed,ring)).toThrow();expect(()=>openGenerationGrant(scope,sealed,{activeKeyId:"v1",keys:{v1:Buffer.alloc(32,8)}})).toThrow();expect(()=>openGenerationGrant(scope,{...sealed,tag:Buffer.alloc(16).toString("base64")},ring)).toThrow();});
 it("denies unbounded and privileged replay payloads",()=>{for(const body of [{...grant.body,autoContinue:false},{...grant.body,providerRecovery:{}},{...grant.body,baseVersion:1},{...grant.body,initialGeneration:false},{...grant.body,conversation:[{}]}])expect(validGenerationGrant({...grant,body},scope)).toBe(false);expect(validGenerationGrant({...grant,recoveries:6},scope)).toBe(false);});
 it("only trusts the exact in-process Request object",()=>{const req=new Request("https://fixture.invalid/api/build/projects/project_1/assistant/intent",{method:"POST"});const b={scope,grant,priorRunning:false,ownership:{projectId:scope.projectId,check:async()=>{},close:async()=>{}}};bindDurableGenerationRequest(req,b);expect(durableGenerationBinding(req)).toBe(b);expect(durableGenerationBinding(req.clone())).toBeUndefined();expect(()=>bindDurableGenerationRequest(req,b)).toThrow();expect(()=>bindDurableGenerationRequest(new Request("https://fixture.invalid/api/other",{method:"POST"}),b)).toThrow();});
});

it("seals a saved-source repair without permitting another capability lane",()=>{
 const savedScope={...scope,sourceVersion:3};const repair:GenerationGrant={...grant,route:"edit",body:{prompt:"fix compiler",baseVersion:3,conversation:[],autoContinue:true,autoApplyVerified:false,savedRepair:{savedVersion:2,paths:["src/Cart.tsx"]}}};
 const sealed=sealGenerationGrant(savedScope,repair,ring);expect(openGenerationGrant(savedScope,sealed,ring)).toEqual(repair);
 expect(validGenerationGrant({...repair,route:"intent"},savedScope)).toBe(false);
 for(const extra of [{standaloneDraft:true},{upgradeExistingMedia:true},{resumeCheckpoint:true},{agentImageGenerationRequired:true},{pagePath:"/"}])expect(validGenerationGrant({...repair,body:{...repair.body,...extra}},savedScope)).toBe(false);
});
