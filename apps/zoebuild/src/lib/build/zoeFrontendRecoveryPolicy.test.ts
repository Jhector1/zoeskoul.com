import {describe,expect,it} from "vitest";
import {createHash} from "node:crypto";
import {hasFrontendOnlyBase,isSimpleFrontendRequest,prepareFrontendVerificationRecovery} from "./zoeFrontendRecoveryPolicy";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";

const paths=new Set(["src/routes/index.tsx","src/styles.css"]);
const stagedEdits=[{path:"src/routes/index.tsx",content:'const tasks=localStorage.getItem("tasks");',create:false},{path:"src/styles.css",content:".list { display: grid; }",create:false}];
const digest=(edits:ZoeAgentCheckpointState["stagedEdits"])=>createHash("sha256").update(JSON.stringify([...edits].sort((a,b)=>a.path.localeCompare(b.path)))).digest("hex");
const state:ZoeAgentCheckpointState={sourceScope:"standalone-draft",standaloneFunctionalTesting:false,phase:"working",nextStep:2,stagedEdits,fullyReadPaths:["package.json",...paths],inspected:[["package.json",[{start:0,end:10}]],...Array.from(paths,path=>[path,[{start:0,end:10}]] as const)],responseCorrections:0,observations:[{action:"standalone-draft-prepared",arguments:{draftSha256:digest(stagedEdits)},response:{state:"unverified-draft",summary:"Local task manager",stagedFileCount:2}}]};
const withEdits=(edits:ZoeAgentCheckpointState["stagedEdits"]):ZoeAgentCheckpointState=>({...state,stagedEdits:edits,observations:[{action:"standalone-draft-prepared",arguments:{draftSha256:digest(edits)},response:{state:"unverified-draft",summary:"Local task manager",stagedFileCount:edits.length}}]});
describe("initial frontend architecture recovery",()=>{
 it("defaults a simple utility without requiring implementation keywords",()=>{
  expect(isSimpleFrontendRequest("Create a todo app",[{role:"user",text:"hello"},{role:"assistant",text:"Hello!"},{role:"user",text:"what your name"}])).toBe(true);
  for(const prompt of ["Create a shared task management application where users can sign in","Create a todo app with PostgreSQL","Create a todo app across devices","Can I create a todo app?","hello"])expect(isSimpleFrontendRequest(prompt,[])).toBe(false);
  expect(isSimpleFrontendRequest("Create a todo app",[{role:"user",text:"I need it to sync between devices"}])).toBe(false);
 });
 it("refuses database-bearing base sources",()=>{
  const files=[{path:"package.json",content:'{"dependencies":{"react":"19.0.0"}}'}];
  expect(hasFrontendOnlyBase(files)).toBe(true);
  expect(hasFrontendOnlyBase([...files,{path:"prisma/schema.prisma",content:""}])).toBe(false);
  expect(hasFrontendOnlyBase([{path:"package.json",content:'{"dependencies":{"@prisma/client":"7.8.0"}}'}])).toBe(false);
  expect(hasFrontendOnlyBase([])).toBe(false);
 });
 it("preserves staged bytes and consumed ordinal, does not produce save evidence",()=>{
  const recovered=prepareFrontendVerificationRecovery(state,paths)!;
  expect(recovered).not.toBeNull();
  expect(recovered.phase).toBe("verification-pending");
  expect(recovered.sourceScope).toBeUndefined();
  expect(recovered.standaloneFunctionalTesting).toBeUndefined();
  expect(recovered.nextStep).toBe(state.nextStep);
  expect(recovered.stagedEdits).toEqual(state.stagedEdits);
  expect(recovered.fullyReadPaths).toEqual([...paths]);
  expect(recovered.verifiedCandidate).toBeUndefined();
  expect(recovered.observations.slice(0,-1)).toEqual(state.observations);
  expect(recovered.observations.at(-1)?.action).toBe("frontend-verification-recovered");
  expect(prepareFrontendVerificationRecovery(recovered,paths)).toBeNull();
 });
 it("rejects unsafe or incomplete candidates instead of weakening verification",()=>{
  for(const edit of [
   {path:"prisma/schema.prisma",content:"model Task {}",create:true},
   {path:"package.json",content:"{}",create:false},
   {path:"src/server/tasks.ts",content:"",create:true},
   {path:"src/lib/tasks.ts",content:'import {PrismaClient} from "@prisma/client"',create:true},
   {path:"src/components/Tasks.tsx",content:'fetch("/api/tasks")',create:true},
  ])expect(prepareFrontendVerificationRecovery(withEdits([...stagedEdits,edit]),paths)).toBeNull();
  expect(prepareFrontendVerificationRecovery(withEdits([stagedEdits[1]!]),paths)).toBeNull();
  expect(prepareFrontendVerificationRecovery({...state,observations:[]},paths)).toBeNull();
  expect(prepareFrontendVerificationRecovery({...state,stagedEdits:[...stagedEdits,{path:"src/styles.css",content:"changed",create:false}]},paths)).toBeNull();
  expect(prepareFrontendVerificationRecovery({...state,standaloneFunctionalTesting:undefined},paths)).toBeNull();
  expect(prepareFrontendVerificationRecovery({...state,observations:[{action:"standalone-browser-rejected",arguments:{},response:{}},...state.observations]},paths)).toBeNull();
 });
});
