import {describe,it,expect} from "vitest";
import {createHash} from "node:crypto";
import {reopenStandaloneBrowserRepair,type StandaloneBrowserRepairEvidence} from "./zoeStandaloneBrowserRepair";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
const hash="a".repeat(64),checks=[{op:"assert-text" as const,text:"Inventory"}];
const evidence:StandaloneBrowserRepairEvidence={attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:hash,artifactSha256:hash,browserSha256:createHash("sha256").update(JSON.stringify(checks)).digest("hex"),failedStep:0,checks};
const state:ZoeAgentCheckpointState={sourceScope:"standalone-draft",phase:"working",nextStep:7,stagedEdits:[{path:"src/routes/index.tsx",content:"draft",create:false}],fullyReadPaths:["src/routes/index.tsx"],inspected:[],responseCorrections:0,observations:[{action:"standalone-draft-prepared",arguments:{draftSha256:hash},response:{state:"unverified-draft",summary:"Draft",stagedFileCount:1}}],standaloneDependencyPreparation:{format:1,sourceSha256:hash,specificationSha256:hash,draftSha256:hash,snapshotSha256:hash,dependencyMode:"resolved",lockfile:"lock",approval:"seal"}};
describe("Exact standalone browser repair",()=>{
 it("preserves all staged source and next ordinal; removes stale dependency approval only",()=>{const result=reopenStandaloneBrowserRepair(state,evidence);expect(result.nextStep).toBe(state.nextStep);expect(result.stagedEdits).toEqual(state.stagedEdits);expect(result.fullyReadPaths).toEqual(state.fullyReadPaths);expect(result.standaloneDependencyPreparation).toBeUndefined();expect(result.observations.at(-1)).toMatchObject({action:"standalone-browser-rejected",response:{failedStep:0,assertion:checks[0]}});expect(state.standaloneDependencyPreparation).toBeDefined();});
 it("refuses mismatched snapshot, plan, step, reused attempt and ordinary task",()=>{for(const change of [{snapshotSha256:"b".repeat(64)},{browserSha256:"b".repeat(64)},{failedStep:1},{attemptId:"invalid"}])expect(()=>reopenStandaloneBrowserRepair(state,{...evidence,...change})).toThrow();expect(()=>reopenStandaloneBrowserRepair({...state,sourceScope:undefined},evidence)).toThrow();const repaired=reopenStandaloneBrowserRepair(state,evidence);expect(()=>reopenStandaloneBrowserRepair({...state,observations:[...repaired.observations,...state.observations]},evidence)).toThrow();});
});

it("retains bounded browser session and RPC observations with the exact failed check",()=>{
 const observation={route:"/",cookieCount:0,pendingRpc:0,rpcResponses:1,postSuccess:1,postFailure:0,lastRpcStatus:200};
 const result=reopenStandaloneBrowserRepair(state,{...evidence,observation});
 expect(result.observations.at(-1)).toMatchObject({response:{browserObservation:observation}});
 expect(()=>reopenStandaloneBrowserRepair(state,{...evidence,observation:{...observation,route:"/unbound"}})).toThrow();
});
