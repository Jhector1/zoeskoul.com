import {reopenStandaloneBrowserRepair} from "./zoeStandaloneBrowserRepair";
import {parseStandaloneDraftVerificationPlan,readStandaloneDraftVerificationPlan} from "./standaloneDraftVerificationPlan";
import {expect,it} from "vitest";
import {reopenStandaloneCompilerPreflight,finalizeStandaloneCompilerRepair,finalizeStandaloneRepair,standaloneCompilerFailureEvidence,standaloneFullCompilerLocations} from "./zoeStandaloneCompilerPreflight";
import {candidateCommitRequestDigest} from "./zoeVerifiedCandidateEvidence";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
const hash="a".repeat(64);
function fixture(content:string):ZoeAgentCheckpointState{
 const stagedEdits=[{path:"src/routes/index.tsx",content,create:false}];const draftSha256=candidateCommitRequestDigest(stagedEdits);
 return {sourceScope:"standalone-draft",phase:"working",nextStep:36,stagedEdits,fullyReadPaths:["src/routes/index.tsx"],inspected:[],responseCorrections:0,observations:[{action:"standalone-draft-prepared",arguments:{draftSha256},response:{state:"unverified-draft",summary:"Draft",stagedFileCount:1}}],standaloneDependencyPreparation:{format:1,sourceSha256:hash,specificationSha256:hash,draftSha256,snapshotSha256:hash,dependencyMode:"resolved",lockfile:"lock",approval:"seal"}};
}
it("reopens only the exact rejected candidate, preserving all source and ordinal",()=>{
 const state=fixture('const Page=()=> <div id="a" id="b"/>;');const original=JSON.stringify(state);
 const result=reopenStandaloneCompilerPreflight(state,hash)!;
 expect(result.nextStep).toBe(36);expect(result.stagedEdits).toEqual(state.stagedEdits);expect(result.fullyReadPaths).toEqual(state.fullyReadPaths);expect(result.standaloneDependencyPreparation).toBeUndefined();
 expect(result.observations.at(-1)).toMatchObject({action:"standalone-compiler-preflight-rejected",arguments:{snapshotSha256:hash},response:{diagnostics:[{path:"src/routes/index.tsx",code:"TS17001"}]}});expect(JSON.stringify(state)).toBe(original);
 for(const invalid of [{...state,sourceScope:undefined},{...state,observations:[]},{...state,stagedEdits:[{...state.stagedEdits[0]!,content:"changed"}]},result])expect(()=>reopenStandaloneCompilerPreflight(invalid,hash)).toThrow("AGENT_CHECKPOINT_CONFLICT");
 expect(()=>reopenStandaloneCompilerPreflight(state,"b".repeat(64))).toThrow("AGENT_CHECKPOINT_CONFLICT");
});
it("does not turn missing imports into a repair or a verification grant",()=>{
 expect(reopenStandaloneCompilerPreflight(fixture('import {Missing} from "./missing"; const Page=()=> <Missing/>;'),hash)).toBeNull();
});


it("recovers a corrected submitted candidate at the same ordinal without granting verification",()=>{
 const rejected=reopenStandaloneCompilerPreflight(fixture('const Page=()=> <div id="a" id="b"/>;'),hash)!;
 const path=rejected.stagedEdits[0]!.path,content='const Page=()=> <div id="a"/>;';
 const read={action:"read_staged",arguments:{path,offset:0,limit:24000},response:{path,source:"staged",offset:0,content}};
 const corrected:ZoeAgentCheckpointState={...rejected,nextStep:48,stagedEdits:[{path,content,create:false}],observations:[...rejected.observations,{action:"patch",arguments:{},response:{paths:[path],stagedFileCount:1}},read,read,read]};
 const result=finalizeStandaloneCompilerRepair(corrected)!;
 expect(result.nextStep).toBe(48);expect(result.stagedEdits).toEqual(corrected.stagedEdits);expect(result.observations.at(-1)).toMatchObject({action:"standalone-draft-prepared",response:{state:"unverified-draft",stagedFileCount:1}});
 expect(result.standaloneDependencyPreparation).toBeUndefined();expect(result.verifiedCandidate).toBeUndefined();
 expect(finalizeStandaloneCompilerRepair({...corrected,stagedEdits:rejected.stagedEdits})).toBeNull();
 expect(finalizeStandaloneCompilerRepair({...corrected,observations:corrected.observations.slice(0,-3)})).toMatchObject({nextStep:48,stagedEdits:corrected.stagedEdits});
 expect(finalizeStandaloneCompilerRepair({...corrected,observations:[...rejected.observations,read]})).toBeNull();
 expect(finalizeStandaloneCompilerRepair({...corrected,observations:[...corrected.observations,{action:"unstage",arguments:{path},response:{}}]})).toBeNull();
 expect(finalizeStandaloneCompilerRepair(result)).toBeNull();
});

it("retains only authenticated full compiler locations in exact staged paths",()=>{
 const state=fixture('const Page=()=> <Missing/>;');const path=state.stagedEdits[0]!.path;
 const valid={code:"TS2304",path,line:1,column:18};
 const result=reopenStandaloneCompilerPreflight(state,hash,[valid,{...valid,path:"../secret"},{...valid,code:"untrusted"}])!;
 expect(result.stagedEdits).toEqual(state.stagedEdits);expect(result.nextStep).toBe(state.nextStep);
 expect(result.standaloneDependencyPreparation).toBeUndefined();
 expect(result.observations.at(-1)).toMatchObject({response:{diagnostics:[valid]}});
 expect(reopenStandaloneCompilerPreflight(state,hash,[{...valid,path:"generated.ts"}])).toBeNull();
 expect(()=>reopenStandaloneCompilerPreflight(state,"b".repeat(64),[valid])).toThrow("AGENT_CHECKPOINT_CONFLICT");
});


it("retains a successful repair despite earlier rejected actions and read-only history",()=>{
 const rejected=reopenStandaloneCompilerPreflight(fixture('const Page=()=> <div id="a" id="b"/>;'),hash)!;
 const path=rejected.stagedEdits[0]!.path,content='const Page=()=> <div id="a"/>;';
 const failed={action:"patch",arguments:{},response:{error:"PATCH_ANCHOR_AMBIGUOUS",patchIndex:0}};
 const invalid={action:"model-step-rejected",arguments:{},response:{reason:"INVALID_ACTION",stagedFileCount:1}};
 const read={action:"read_staged",arguments:{path},response:{path,source:"staged",content:"[already staged; reread if needed]"}};
 const success={action:"patch",arguments:{},response:{paths:[path,path],stagedFileCount:1}};
 const corrected:ZoeAgentCheckpointState={...rejected,nextStep:84,stagedEdits:[{path,content,create:false}],observations:[...rejected.observations,{action:"inspect",arguments:{},response:{reads:[]}},{action:"search",arguments:{},response:{matches:[]}},failed,read,success,invalid,read]};
 const prior=JSON.stringify(corrected);const result=finalizeStandaloneCompilerRepair(corrected)!;
 expect(result.nextStep).toBe(84);expect(result.stagedEdits).toEqual(corrected.stagedEdits);expect(result.observations.slice(0,-1)).toEqual(corrected.observations);expect(result.verifiedCandidate).toBeUndefined();expect(result.standaloneDependencyPreparation).toBeUndefined();expect(JSON.stringify(corrected)).toBe(prior);
 for(const extra of [{action:"stage",arguments:{},response:{}},{action:"unstage",arguments:{},response:{}},{action:"provider-outcome-unresolved",arguments:{},response:{}},{action:"patch",arguments:{},response:{error:"UNKNOWN_FAILURE"}},{action:"patch",arguments:{},response:{paths:["outside.ts"]}},{action:"model-step-rejected",arguments:{},response:{reason:"INVALID_ACTION",stagedFileCount:2}}])expect(finalizeStandaloneCompilerRepair({...corrected,observations:[...corrected.observations,extra]})).toBeNull();
 expect(finalizeStandaloneCompilerRepair({...corrected,observations:corrected.observations.filter(o=>o!==success)})).toBeNull();
 expect(finalizeStandaloneCompilerRepair({...corrected,stagedEdits:rejected.stagedEdits})).toBeNull();
 expect(finalizeStandaloneCompilerRepair({...corrected,stagedEdits:[{path,content:'const Page=()=> <div id="a" id="b" id="c"/>;',create:false}]})).toBeNull();
});

// Browser rejection carries a frozen, previously submitted functional plan.
function browserRepairFixture(){
 const original=fixture('const Page=()=> <div>Before</div>;');
 const plan=parseStandaloneDraftVerificationPlan({browserChecks:[{op:"click",role:"button",name:"Save"},{op:"assert-text",text:"Saved"}],readbackChecks:[{table:"users",keyColumn:"email",keyValue:"test@example.invalid",valueColumn:"name",value:"Synthetic"}]});
 const prepared={...original,observations:original.observations.map(o=>({...o,response:{...(o.response as object),verificationPlan:plan}}))};
 const rejected=reopenStandaloneBrowserRepair(prepared,{attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:hash,artifactSha256:hash,browserSha256:plan.browserSha256,failedStep:1,checks:plan.browserChecks});
 const path=original.stagedEdits[0]!.path;
 const corrected:ZoeAgentCheckpointState={...rejected,nextStep:37,stagedEdits:[{path,content:'const Page=()=> <div>Saved</div>;',create:false}],observations:[...rejected.observations,{action:"patch",arguments:{},response:{paths:[path],stagedFileCount:1}}]};
 return {plan,rejected,corrected};
}
it("prepares exact browser repair without changing source, ordinal or original plan",()=>{
 const {plan,corrected}=browserRepairFixture();const original=JSON.stringify(corrected);
 const result=finalizeStandaloneRepair(corrected)!;
 expect(result.nextStep).toBe(corrected.nextStep);expect(result.stagedEdits).toEqual(corrected.stagedEdits);expect(result.observations.slice(0,-1)).toEqual(corrected.observations);
 expect(readStandaloneDraftVerificationPlan(result)).toEqual(plan);expect(result.verifiedCandidate).toBeUndefined();expect(result.standaloneDependencyPreparation).toBeUndefined();expect(JSON.stringify(corrected)).toBe(original);
 expect(finalizeStandaloneCompilerRepair(corrected)).toBeNull();expect(finalizeStandaloneRepair(result)).toBeNull();
});
it("denies unchanged, unbound, malformed, already rejected or non-source browser repair",()=>{
 const {corrected,rejected}=browserRepairFixture();const [submitted,fail,patch]=corrected.observations;
 for(const state of [{...corrected,stagedEdits:rejected.stagedEdits},{...corrected,observations:[fail!,patch!]},{...corrected,observations:[submitted!,{...fail!,arguments:{...fail!.arguments,planSha256:hash}},patch!]},{...corrected,observations:[submitted!,{...fail!,response:{...(fail!.response as object),failedStep:0}},patch!]},{...corrected,observations:[submitted!,fail!]},{...corrected,observations:[submitted!,fail!,{...patch!,response:{paths:["package.json"],stagedFileCount:1}}]},{...corrected,observations:[submitted!,fail!,patch!,{action:"stage",arguments:{},response:{}}]},{...corrected,stagedEdits:[{...corrected.stagedEdits[0]!,content:'const Page=()=> <div id="a" id="b"/>;'}]},{...corrected,observations:[{...fail!,arguments:{...fail!.arguments,draftSha256:candidateCommitRequestDigest(corrected.stagedEdits)}},...corrected.observations]}])expect(finalizeStandaloneRepair(state)).toBeNull();
});

it("retains Vite import evidence in the same prepared-draft recovery transition without invented coordinates",()=>{
 const state=fixture('import {Missing} from "./missing"; const Page=()=> <Missing/>;');
 const path=state.stagedEdits[0]!.path,issue={code:"UNRESOLVED_IMPORT",path,line:null,column:null,subject:"./missing"};
 const locations=standaloneFullCompilerLocations(state,[issue]);
 expect(locations).toEqual([{code:"UNRESOLVED_IMPORT",path,subject:"./missing"}]);
 const rejected=reopenStandaloneCompilerPreflight(state,hash,locations)!;
 expect(rejected.nextStep).toBe(state.nextStep);expect(rejected.stagedEdits).toEqual(state.stagedEdits);
 expect(rejected.observations.at(-1)).toMatchObject({action:"standalone-compiler-preflight-rejected",arguments:{snapshotSha256:hash},response:{diagnostics:locations}});
 expect(rejected.verifiedCandidate).toBeUndefined();expect(rejected.standaloneDependencyPreparation).toBeUndefined();
 const repaired={...rejected,nextStep:state.nextStep+1,stagedEdits:[{path,content:'const Page=()=> <div/>;',create:false}],observations:[...rejected.observations,{action:"patch",arguments:{},response:{paths:[path],stagedFileCount:1}}]};
 expect(finalizeStandaloneCompilerRepair(repaired)).toMatchObject({stagedEdits:repaired.stagedEdits,nextStep:repaired.nextStep});
});
it("does not authorize repair for unscoped, generic or fabricated Vite evidence",()=>{
 const state=fixture('import {Missing} from "./missing"; const Page=()=> <Missing/>;');
 const path=state.stagedEdits[0]!.path,issue={code:"UNRESOLVED_IMPORT",path,line:null,column:null,subject:"./missing"};
 expect(standaloneFullCompilerLocations(state,[{...issue,path:"src/other.ts"},{...issue,subject:"./not-present"},{...issue,subject:"/secret"},{...issue,line:-1},{...issue,column:1},{...issue,code:"BUNDLER_ERROR"},{...issue,code:"unknown"}])).toEqual([]);
 expect(standaloneFullCompilerLocations(state,[{...issue,code:"SYNTAX_ERROR",line:1,column:2,subject:"untrusted log"}])).toEqual([{code:"SYNTAX_ERROR",path,line:1,column:2}]);
 expect(standaloneFullCompilerLocations(state,Array(17).fill(issue))).toEqual([]);
 expect(reopenStandaloneCompilerPreflight(state,hash,[{code:"BUNDLER_ERROR",path}])).toBeNull();
});

it("uses the same trusted failure admission for tsc and Vite without treating infrastructure as source failure",()=>{
 const issue={code:"UNRESOLVED_IMPORT",path:"src/routes/index.tsx",line:null,column:null,subject:"./missing"} as const;
 const diagnostic={stage:"build",category:"nonzero-exit",exitCode:1,oomKilled:false,timedOut:false,logProbe:"available",compilerDiagnostics:[],buildFeedback:{tool:"vite",issues:[issue]}} as const;
 expect(standaloneCompilerFailureEvidence(diagnostic)).toEqual([issue]);
 const tsc={code:"TS2307",path:issue.path,line:1,column:2};
 expect(standaloneCompilerFailureEvidence({...diagnostic,compilerDiagnostics:[tsc],buildFeedback:{tool:"tsc",issues:[]}})).toEqual([tsc]);
 for(const changed of [{...diagnostic,oomKilled:true},{...diagnostic,timedOut:true},{...diagnostic,exitCode:0},{...diagnostic,exitCode:null},{...diagnostic,stage:"install" as const},{...diagnostic,logProbe:"empty" as const},{...diagnostic,category:"registry-network" as const},{...diagnostic,buildFeedback:undefined}])expect(standaloneCompilerFailureEvidence(changed)).toBeNull();
});
