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


describe("repeated compiler patterns across candidate revisions",()=>{
 const oldDigest="b".repeat(64);
 const diagnostic={path,code:"TS2307",line:4,column:2};
 const failure=(digest:string,diagnostics:unknown[],action="standalone-compiler-preflight-rejected")=>({...reject(action,digest),response:{diagnostics}});
 const prior=failure(oldDigest,[diagnostic]);
 const current=failure(draftSha256,[{...diagnostic,line:12}]);
 const prepared=reject("standalone-draft-prepared");
 it("changes method immediately on recurring compiler patterns even after source changes and line shifts",()=>{
  const observations=[prior,{action:"patch",arguments:{},response:{paths:[path]}},prepared,current];
  const strategy=currentZoeAgentRepairStrategy({...base,observations});
  expect(strategy).toMatchObject({kind:"standalone-compiler-preflight-rejected",mode:"change-repair-method"});
  expect(strategy?.nextAction).toContain("different evidence-supported correction");
 });
 it("handles the same Vite subject without inventing coordinates and keeps different subjects distinct",()=>{
  const issue={path,code:"UNRESOLVED_IMPORT",subject:"./inventory"};
  const older=failure(oldDigest,[issue]);
  expect(currentZoeAgentRepairStrategy({...base,observations:[older,prepared,failure(draftSha256,[issue])]})).toMatchObject({mode:"change-repair-method"});
  expect(currentZoeAgentRepairStrategy({...base,observations:[older,prepared,failure(draftSha256,[{...issue,subject:"./other"}])]})).toMatchObject({mode:"diagnose-and-repair"});
 });
 it("does not reinterpret stale, generic, different or intervening successful evidence as recurrence",()=>{
  for(const observations of [[prior,prepared,failure(draftSha256,[{...diagnostic,code:"TS2322"}])],[current,prepared,current],[prior,reject("candidate-intermediate-passed",oldDigest),current],[failure(oldDigest,[{code:"BUNDLER_ERROR",path,line:1}]),failure(draftSha256,[{code:"BUNDLER_ERROR",path,line:1}])],[failure(oldDigest,[{...diagnostic,path:"src/foreign.ts"}]),failure(draftSha256,[{...diagnostic,path:"src/foreign.ts"}])]]){
   expect(currentZoeAgentRepairStrategy({...base,observations})).toMatchObject({mode:"diagnose-and-repair"});
  }
  expect(currentZoeAgentRepairStrategy({...base,observations:[prior,current],draftSha256:"c".repeat(64)})).toBeUndefined();
 });
 it("retains ordinary compiler routing and prioritizes a newer structural problem",()=>{
  const observations=[failure(oldDigest,[diagnostic],"candidate-build-rejected"),failure(draftSha256,[diagnostic],"candidate-build-rejected")];
  expect(currentZoeAgentRepairStrategy({...base,observations})).toMatchObject({kind:"candidate-build-rejected",mode:"change-repair-method"});
  expect(currentZoeAgentRepairStrategy({...base,observations,syntaxDiagnostics:[diagnostic]})).toMatchObject({kind:"syntax",mode:"diagnose-and-repair"});
 });
 it("changes syntax repair method only when changed source repeats the diagnostic pattern",()=>{
  const diagnostic={path,code:"TS1005",line:2,column:1};
  const prior={action:"candidate-syntax-rejected",arguments:{draftSha256:oldDigest},response:{diagnostics:[diagnostic]}};
  const changed={...prior,arguments:{draftSha256}};
  const staged={action:"stage",arguments:{},response:{paths:[path]}};
  expect(currentZoeAgentRepairStrategy({...base,observations:[prior,staged],syntaxDiagnostics:[{...diagnostic,line:9}]}))
    .toMatchObject({kind:"syntax",mode:"change-repair-method"});
  expect(currentZoeAgentRepairStrategy({...base,observations:[changed,staged],syntaxDiagnostics:[{...diagnostic,line:2}]}))
    .toMatchObject({kind:"syntax",mode:"diagnose-and-repair"});
  const withExcerpt={...diagnostic,excerpt:"const a = /\\s/;"};
  const otherExcerpt={...diagnostic,line:8,excerpt:"const b = /\\d/;"};
  const priorWithExcerpt={...prior,response:{diagnostics:[withExcerpt]}};
  expect(currentZoeAgentRepairStrategy({...base,observations:[priorWithExcerpt,staged],syntaxDiagnostics:[otherExcerpt]}))
    .toMatchObject({kind:"syntax",mode:"diagnose-and-repair"});
  expect(currentZoeAgentRepairStrategy({...base,observations:[priorWithExcerpt,staged],syntaxDiagnostics:[{...withExcerpt,line:9}]}))
    .toMatchObject({kind:"syntax",mode:"change-repair-method"});
 });
});
