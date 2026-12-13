import {describe,it,expect} from "vitest";
import {currentZoeAgentRepairStrategy} from "./zoeAgentRepairStrategy";
import {zoeSourceSha256} from "./zoeExactSourcePatch";
import {compactZoeAgentContext} from "./zoeAgentContextWindow";
const path="src/server/inventory.server.ts",content="// 😀\nexport const broken = ;",sha256=zoeSourceSha256(content),draftSha256="a".repeat(64);
const draft={path,content,create:true},drafts=new Map([[path,draft]]);
const base={drafts,draftSha256,syntaxDiagnostics:[],dependencyIssue:null,policyDiagnostics:[],observations:[]};
const reject=(action:string,digest=draftSha256)=>({action,arguments:{draftSha256:digest},response:{}});
const read={action:"read_staged",arguments:{path},response:{}};
const failed={action:"patch",arguments:{},response:{error:"PATCH_ANCHOR_MISSING",path,sha256,repairDraftSha256:draftSha256,matchingOffsets:[]}};
describe("current evidence repair strategy",()=>{
 it.each(["candidate-syntax-rejected","standalone-compiler-preflight-rejected","candidate-build-rejected","candidate-build-investigation","candidate-runtime-rejected","candidate-browser-rejected","candidate-source-investigation","candidate-functional-rejected","standalone-browser-rejected"])("routes %s using only exact current verification evidence",action=>{
   expect(currentZoeAgentRepairStrategy({...base,observations:[reject(action)]})).toMatchObject({kind:action,mode:"diagnose-and-repair"});
   expect(currentZoeAgentRepairStrategy({...base,observations:[reject(action,"b".repeat(64))]})).toBeUndefined();
   expect(currentZoeAgentRepairStrategy({...base,observations:[reject(action),reject("candidate-intermediate-passed")]})).toBeUndefined();
 });
 it("prioritizes recomputed syntax, dependency and policy issues",()=>{
   const diagnostics=[{path,code:"TS1109"}];
   expect(currentZoeAgentRepairStrategy({...base,syntaxDiagnostics:diagnostics,dependencyIssue:{path:"package.json"},policyDiagnostics:diagnostics,observations:[reject("candidate-runtime-rejected")]})).toMatchObject({kind:"syntax"});
   expect(currentZoeAgentRepairStrategy({...base,dependencyIssue:{path:"package.json"},policyDiagnostics:diagnostics})).toMatchObject({kind:"dependency"});
   expect(currentZoeAgentRepairStrategy({...base,policyDiagnostics:diagnostics})).toMatchObject({kind:"source-policy"});
 });
 it("does not convert infrastructure failures, passed evidence or unknown actions into code repair",()=>{
   for(const action of ["candidate-intermediate-passed","verification-interrupted","AGENT_BUILD_PAUSED","toString","standalone-draft-prepared"])expect(currentZoeAgentRepairStrategy({...base,observations:[reject(action)]})).toBeUndefined();
 });
 it("returns exact current staged source for rejected selectors and changes strategy before another repeated action",()=>{
   const input={...base,observations:[failed,read,read]};
   const before=structuredClone(input);
   const strategy=currentZoeAgentRepairStrategy(input);
   expect(strategy).toMatchObject({kind:"patch",mode:"change-repair-method",patchRecovery:{error:"PATCH_ANCHOR_MISSING",path,sha256,sourcePage:{path,sha256,offset:0,content,nextOffset:null}}});
   expect(currentZoeAgentRepairStrategy({...base,observations:[failed,failed]})).toMatchObject({mode:"change-repair-method"});
   expect(input).toEqual(before);
 });
 it("does not resurrect an old selector after source or the latest mutation changed",()=>{
   expect(currentZoeAgentRepairStrategy({...base,observations:[failed],draftSha256:"b".repeat(64)})).toBeUndefined();
   expect(currentZoeAgentRepairStrategy({...base,observations:[failed],drafts:new Map([[path,{...draft,content:"different"}]])})).toBeUndefined();
   expect(currentZoeAgentRepairStrategy({...base,observations:[failed,{action:"stage",arguments:{},response:{paths:[path]}}]})).toBeUndefined();
   expect(currentZoeAgentRepairStrategy({...base,observations:[{...failed,response:{...failed.response,sha256:"invalid"}}]})).toBeUndefined();
 });
 it("keeps a bounded UTF-16 page around the current exact occurrence in a large file",()=>{
   const text="// 😀\n".repeat(600)+"export const needle = 1;",hash=zoeSourceSha256(text),at=text.indexOf("needle");
   const strategy=currentZoeAgentRepairStrategy({...base,drafts:new Map([[path,{...draft,content:text}]]),observations:[{...failed,response:{...failed.response,error:"PATCH_RANGE_MISMATCH",sha256:hash,matchingOffsets:[at]}}]});
   const page=strategy?.patchRecovery?.sourcePage as {offset:number;content:string;sha256:string};
   expect(page.sha256).toBe(hash);expect(page.content).toContain("needle");expect(page.content).toBe(text.slice(page.offset,page.offset+page.content.length));expect(page.content.length).toBeLessThanOrEqual(802);
 });
 it("preserves current recovery evidence through context compaction or refuses before dispatch",()=>{
   const strategy=currentZoeAgentRepairStrategy({...base,observations:[failed,read,read]});
   const request={system:"Implement",schemaName:"repair",user:JSON.stringify({instruction:"Build the app",conversation:[{role:"user",content:"old ".repeat(5000)}],observations:[failed,read,read],stagedFiles:[{path,characters:content.length}],repairStrategy:strategy,prefetchedSources:[]})};
   let accepted=0,refused=0;
   for(let budget=500;budget<=6000;budget+=100){const packed=compactZoeAgentContext(request,budget);if(packed){expect(JSON.parse(packed.user).repairStrategy).toEqual(strategy);accepted++;}else refused++;}
   expect(accepted).toBeGreaterThan(0);expect(refused).toBeGreaterThan(0);
 });
});
