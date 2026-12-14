import {parseStandaloneDraftVerificationPlan,readStandaloneDraftVerificationPlan} from "./standaloneDraftVerificationPlan";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import type {BuildProjectReadPort} from "@zoeskoul/build-application";
import {assertRegisteredDependencyBootstrapFiles,sealProjectDependencies,verifyProjectDependencies} from "@zoeskoul/build-preparation";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {pathOf} from "@zoeskoul/learner-workspace/ide/fsTree";
import {aiCreditResultKeyring} from "./aiCreditResultCrypto";
import {openZoeAgentCheckpoint,sealZoeAgentCheckpoint} from "./zoeAgentCheckpointStore";
import type {ZoeAgentCheckpointDraft} from "./zoeAgentCheckpointState";
import {candidateCommitRequestDigest} from "./zoeVerifiedCandidateEvidence";
import type {BuildDependencyLockExecutor} from "./bootstrapBuildProjectLockfile";
import {prepareOwnedStandaloneDraftDependencies} from "./zoeStandaloneDraftDependencies";
import {readActiveStandaloneRuntimePlan} from "./standaloneActiveRuntimePlan";
import {approvedStandaloneMigrationAttempt} from "./zoeStandaloneDraftAuthority";
import {runtimeVerificationPlan} from "./standaloneVerificationRuntimeJournal";
import {prepareOwnedStandaloneDraftMigration} from "./zoeStandaloneDraftMigration";
import type {VerificationDatabaseScope} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import type {ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
const migration=vi.hoisted(()=>({admin:vi.fn(),verify:vi.fn(),journal:vi.fn(),allocate:vi.fn(),dispatch:vi.fn(),runtime:vi.fn(),sourceWriter:vi.fn()}));
vi.mock("@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator",()=>({configuredStandaloneDatabaseAdmin:migration.admin,verifyStandaloneDatabaseAdmission:migration.verify,createStandaloneDatabaseJournal:migration.journal,ensureVerificationDatabase:migration.allocate}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{}}));
vi.mock("@zoeskoul/db",()=>({deriveAppDatabaseNames:vi.fn()}));
vi.mock("./saveBuildProjectSource",()=>({createPrismaBuildProjectSourceWriter:migration.sourceWriter}));
vi.mock("./buildExecutorValidation",()=>({executeScopedVerificationMigrationAtRunner:migration.dispatch,executeScopedVerificationRuntimeAtRunner:migration.runtime}));


const secret="fixture-only-dependency-approval-secret-123456789";
const key=Buffer.alloc(32,9).toString("base64");
const executionId="12345678-1234-4234-8234-123456789abc";
const scope={userId:"owner-fixture",buildProjectId:"build_fixture",operationId:`zb:edit:build_fixture:${executionId}`,sourceVersion:4};
const pkg=JSON.stringify({name:"fixture",private:true,packageManager:"pnpm@10.33.0",scripts:{build:"vite build && tsc --noEmit"},dependencies:{react:"19.2.3"}});
const lock="lockfileVersion: '9.0'\n";
const seal=()=>sealProjectDependencies({projectId:scope.buildProjectId,packageJson:pkg,lockfile:lock,secret});
const schemaPath="prisma/schema.prisma";
const defaultEdits=[{path:"package.json",content:JSON.stringify({...JSON.parse(pkg),devDependencies:{prisma:"7.8.0"}}),create:false},
  {path:schemaPath,content:'datasource db { provider = "postgresql" }\nmodel Product { id Int @id }',create:true},
  {path:"prisma/migrations/20260101000000_initial/migration.sql",content:'CREATE TABLE "Product" (id integer PRIMARY KEY);',create:true}];
function fixtureWorkspace(approval=seal()):WorkspaceStateV2{
  const files={"package.json":pkg,"pnpm-lock.yaml":lock,"zoebuild-dependency-approval.json":approval,
    "src/router.tsx":"export const router = {};","src/routes/__root.tsx":"export const Route = {};",
    "src/routes/index.tsx":'import {createFileRoute} from "@tanstack/react-router"; export const Route=createFileRoute("/")({component:()=> <div>Home</div>});',
    "vite.config.ts":"export default {};","tsconfig.json":"{}"};
  const nodes:Record<string,unknown>[]=[];const folders=new Map<string,string>();
  for(const [name,content] of Object.entries(files)){
    const parts=name.split("/");let parentId:string|null=null;
    for(let i=0;i<parts.length-1;i++){
      const f=parts.slice(0,i+1).join("/");if(!folders.has(f)){const id=`folder:${f}`;folders.set(f,id);nodes.push({id,kind:"folder",name:parts[i],parentId,createdAt:1,updatedAt:1});}parentId=folders.get(f)!;
    }
    nodes.push({id:`file:${name}`,kind:"file",name:parts.at(-1),parentId,content,createdAt:1,updatedAt:1});
  }
  const activeFileId="file:src/routes/index.tsx";
  return {version:2,language:"web",nodes,openTabs:[activeFileId],activeFileId,entryFileId:activeFileId,stdin:"",expanded:["folder:src"],leftPct:25} as unknown as WorkspaceStateV2;
}
const files=(w:WorkspaceStateV2)=>new Map(w.nodes.flatMap(n=>n.kind==="file"&&!n.binary?[[pathOf(w.nodes,n.id),n.content] as const]:[]));
function fixture(edits=defaultEdits,workspace=fixtureWorkspace(),override:Partial<ZoeAgentCheckpointDraft["state"]>={}){
  const draft:ZoeAgentCheckpointDraft={format:1,userRequest:"Inventory application",conversation:[],requestedPage:null,funding:"paid",
    state:{sourceScope:"standalone-draft",nextStep:2,phase:"working",stagedEdits:edits,fullyReadPaths:["package.json"],inspected:[],responseCorrections:0,
      observations:[{action:"standalone-draft-prepared",arguments:{draftSha256:candidateCommitRequestDigest([...edits].sort((a,b)=>a.path.localeCompare(b.path)))},response:{state:"unverified-draft",summary:"Inventory draft",stagedFileCount:edits.length}}],...override}};
  const requestSha256=createHash("sha256").update(JSON.stringify([draft.userRequest,draft.conversation,draft.requestedPage])).digest("hex");
  const row={...scope,requestSha256,...sealZoeAgentCheckpoint({...scope,requestSha256},draft,aiCreditResultKeyring({v1:key})),nextStep:draft.state.nextStep,phase:draft.state.phase,stagedFileCount:draft.state.stagedEdits.length};
  type Project=NonNullable<Awaited<ReturnType<BuildProjectReadPort["getOwnedBuildProject"]>>>;
  const project={buildProjectId:scope.buildProjectId,codeProjectId:"code_fixture",title:"Fixture",description:null,status:"draft",stackId:"tanstack-start-v1",sourceVersion:scope.sourceVersion,language:"web",updatedAt:"2026-12-05T00:00:00Z",entryPath:"src/routes/index.tsx",activePath:"src/routes/index.tsx",workspace,
    specification:{version:1,name:"Fixture",projectType:"fullstack-app",targets:["web"],requirements:{backend:true,database:true,auth:false,storage:false,payments:false,email:false,commerce:false},pages:["Home"],stackId:"tanstack-start-v1",deployment:{preference:"managed-runtime"}}} as Project;
  const read=vi.fn(async (owner:string,id:string)=>owner===scope.userId&&id===scope.buildProjectId?structuredClone(project):null);
  const reader:BuildProjectReadPort={getOwnedBuildProject:read,listOwnedBuildProjects:async()=>[]};
  const control:{active:boolean;errorCode:string|null;row:typeof row|null}={active:true,errorCode:null,row};
  const query=vi.fn(async (strings:TemplateStringsArray,...values:unknown[])=>{
    const sql=strings.join("?");
    if(sql.includes('FROM "BuildRun"'))return control.active&&values.includes(scope.userId)&&values.includes(scope.operationId)&&values.includes(executionId)&&values.includes(scope.sourceVersion)?[{errorCode:control.errorCode}]:[];
    if(sql.includes('FROM "ZoeBuildAgentCheckpoint"'))return control.row&&values.includes(scope.userId)&&values.includes(scope.operationId)&&values.includes(scope.buildProjectId)?[structuredClone(control.row)]:[];
    throw Error("Unexpected database operation");
  });
  const write=vi.fn(async(strings:TemplateStringsArray,...v:unknown[])=>{
    expect(strings.join("?")).toContain('INSERT INTO "ZoeBuildAgentCheckpoint"');
    if(!control.row||control.row.contentSha256!==v[15])return 0;
    control.row={...control.row,keyId:String(v[8]),nonce:String(v[9]),tag:String(v[10]),ciphertext:String(v[11]),contentSha256:String(v[12])};return 1;
  });
  const txQuery=vi.fn(async(strings:TemplateStringsArray,..._v:unknown[])=>{
    const sql=strings.join("?");if(sql.includes('FROM "BuildProject"'))return _v.includes(scope.buildProjectId)&&_v.includes(scope.userId)&&_v.includes(scope.sourceVersion)?[{id:scope.buildProjectId}]:[];
    if(sql.includes('FROM "BuildRun"'))return control.active&&control.errorCode===null&&_v.includes(executionId)&&_v.includes(scope.buildProjectId)&&_v.includes(scope.userId)&&_v.includes(scope.operationId)&&_v.includes(String(scope.sourceVersion))?[{id:executionId}]:[];
    if(sql.includes('FROM "ZoeBuildAgentCheckpoint"'))return control.row?[structuredClone(control.row)]:[];
    throw Error("Unexpected checkpoint transaction query");
  });
  const tx={$queryRaw:txQuery,$executeRaw:write};
  const client={$queryRaw:query,$transaction:async(fn:(t:typeof tx)=>Promise<unknown>)=>fn(tx)} as unknown as PrismaClient;
  const execute=vi.fn<BuildDependencyLockExecutor>(async({request})=>{assertRegisteredDependencyBootstrapFiles(request);return {ok:true,result:{protocolVersion:1,operation:"dependency-lock-bootstrap",buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion,output:{path:"pnpm-lock.yaml",content:lock+"# resolved fixture\n"}}};});
  const input={access:{userId:scope.userId,entitlements:[]},buildProjectId:scope.buildProjectId,reader,client,operationId:scope.operationId,baseVersion:scope.sourceVersion,approvedCheckpointSha256:row.contentSha256,executionId,execute};
  return {input,project,read,execute,query,control,row,write,txQuery,readRetained:()=>openZoeAgentCheckpoint({...scope,requestSha256},control.row!,aiCreditResultKeyring({v1:key}))};
}
beforeEach(()=>{vi.stubEnv("ZOEBUILD_DEPENDENCY_APPROVAL_SECRET",secret);vi.stubEnv("ZOEBUILD_AI_RESULT_KEY_V1",key);vi.stubEnv("ZOEBUILD_AI_RESULT_KEY_V2",undefined);vi.stubEnv("ZOEBUILD_AI_RESULT_KEY_V3",undefined);vi.stubEnv("ZOEBUILD_AI_RESULT_ACTIVE_KEY_ID","v1");});
afterEach(()=>vi.unstubAllEnvs());
describe("GEN9F-B private standalone dependency preparation",()=>{
  it("starts the owned checkpoint read while the independent project read is pending",async()=>{
    const f=fixture();const prepared=await prepareOwnedStandaloneDraftDependencies(f.input);
    const originalQuery=f.query.getMockImplementation()!;
    let release!:()=>void;let projectStarted=false,checkpointStarted=false;
    f.read.mockImplementationOnce(async(owner,id)=>{projectStarted=true;await new Promise<void>(resolve=>{release=resolve;});return owner===scope.userId&&id===scope.buildProjectId?structuredClone(f.project):null;});
    f.query.mockImplementation(async (...args)=>{if(args[0].join("?").includes('FROM "ZoeBuildAgentCheckpoint"'))checkpointStarted=true;return originalQuery(...args);});
    const recheck=prepared.assertCurrent();
    try {await vi.waitFor(()=>{expect(projectStarted).toBe(true);expect(checkpointStarted).toBe(true);},{timeout:1000,interval:5});}
    finally {release?.();await recheck;}
  });
  it("retains the AI plan in the encrypted checkpoint and binds it to the signed snapshot without redispatch",async()=>{
    const verificationPlan=parseStandaloneDraftVerificationPlan({browserChecks:[{op:"click",role:"button",name:"Add item"},{op:"assert-text",text:"Added"}],readbackChecks:[{table:"Product",keyColumn:"id",keyValue:"synthetic-id",valueColumn:"quantity",value:"17"}]});
    const f=fixture(defaultEdits,fixtureWorkspace(),{observations:[{action:"standalone-draft-prepared",arguments:{draftSha256:candidateCommitRequestDigest([...defaultEdits].sort((a,b)=>a.path.localeCompare(b.path)))},response:{state:"unverified-draft",summary:"Inventory draft",stagedFileCount:defaultEdits.length,verificationPlan}}]});
    const first=await prepareOwnedStandaloneDraftDependencies(f.input);
    expect(first.verificationPlan).toEqual({snapshotSha256:first.snapshotSha256,plan:verificationPlan});
    expect(readStandaloneDraftVerificationPlan(f.readRetained().state)).toEqual(verificationPlan);
    expect(JSON.stringify(f.control.row)).not.toContain("synthetic-id");
    const recovered=await prepareOwnedStandaloneDraftDependencies({...f.input,approvedCheckpointSha256:first.checkpointSha256});
    expect(recovered.verificationPlan).toEqual(first.verificationPlan);
    expect(f.execute).toHaveBeenCalledOnce();
  });
  it("reads the admitted owned checkpoint, resolves its exact manifest, and returns an unverified workspace without saving",async()=>{
    const f=fixture();const original=structuredClone(f.project);const result=await prepareOwnedStandaloneDraftDependencies(f.input);
    expect(result).toMatchObject({state:"dependencies-prepared-unverified",dependencyMode:"resolved",baseVersion:4,checkpointSha256:f.control.row!.contentSha256,recovered:false});
    expect(result.workspaceSha256).toBe(candidateCommitRequestDigest(result.workspace));
    const map=files(result.workspace);
    expect(map.get(schemaPath)).toBe(defaultEdits[1]!.content);
    expect(map.get("package.json")).toBe(defaultEdits[0]!.content);
    expect(f.execute).toHaveBeenCalledOnce();
    const {request,actorKey}=f.execute.mock.calls[0]![0];
    expect(actorKey).toBe(`u:${createHash("sha256").update(scope.userId).digest("hex")}`);
    expect(request.sourceVersion).toBe(4);expect(request.files.some(x=>x.path==="pnpm-lock.yaml")).toBe(false);
    const requestMap=new Map(request.files.map(x=>[x.path,x.content]));
    verifyProjectDependencies({projectId:scope.buildProjectId,packageJson:requestMap.get("package.json")!,approval:requestMap.get("zoebuild-dependency-approval.json")!,secret});
    verifyProjectDependencies({projectId:scope.buildProjectId,packageJson:map.get("package.json")!,lockfile:map.get("pnpm-lock.yaml")!,approval:map.get("zoebuild-dependency-approval.json")!,secret});
    expect(f.project).toEqual(original);expect(f.control.row!.contentSha256).not.toBe(f.row.contentSha256);expect(f.write).toHaveBeenCalledOnce();
    expect(f.readRetained().state.standaloneDependencyPreparation).toMatchObject({snapshotSha256:result.snapshotSha256,lockfile:map.get("pnpm-lock.yaml"),approval:map.get("zoebuild-dependency-approval.json")});
    expect(JSON.stringify(f.control.row)).not.toContain("# resolved fixture");
    expect(f.query.mock.calls.every(([sql])=>sql.join("").trimStart().startsWith("SELECT"))).toBe(true);
  });
  it("recovers the exact prepared snapshot across an independent request without resolving again",async()=>{
    const f=fixture();const p=await prepareOwnedStandaloneDraftDependencies(f.input);
    const q=await prepareOwnedStandaloneDraftDependencies({...f.input,approvedCheckpointSha256:p.checkpointSha256});
    expect(q.recovered).toBe(true);expect(q.snapshotSha256).toBe(p.snapshotSha256);expect(q.checkpointSha256).toBe(p.checkpointSha256);expect(f.execute).toHaveBeenCalledOnce();expect(f.write).toHaveBeenCalledOnce();
    await expect(prepareOwnedStandaloneDraftDependencies(f.input)).rejects.toThrow();
  });
  it("fails closed when a retained seal or exact snapshot no longer agrees",async()=>{
    for(const field of ["approval","snapshotSha256"] as const){
      const f=fixture();const p=await prepareOwnedStandaloneDraftDependencies(f.input);const stored=f.readRetained();
      const changed={...stored,state:{...stored.state,standaloneDependencyPreparation:{...stored.state.standaloneDependencyPreparation!,[field]:field==="approval"?"{}":"b".repeat(64)}}};
      f.control.row={...f.control.row!,...sealZoeAgentCheckpoint({...scope,requestSha256:f.row.requestSha256},changed,aiCreditResultKeyring({v1:key}))};
      await expect(prepareOwnedStandaloneDraftDependencies({...f.input,approvedCheckpointSha256:f.control.row.contentSha256})).rejects.toThrow();expect(f.execute).toHaveBeenCalledOnce();expect(p.recovered).toBe(false);
    }
  });
  it("retains an already approved saved lock and recovers it without Runner IO",async()=>{
    const f=fixture(defaultEdits.slice(1));const p=await prepareOwnedStandaloneDraftDependencies(f.input);
    const q=await prepareOwnedStandaloneDraftDependencies({...f.input,approvedCheckpointSha256:p.checkpointSha256});
    expect(q.recovered).toBe(true);expect(q.snapshotSha256).toBe(p.snapshotSha256);expect(f.write).toHaveBeenCalledOnce();expect(f.execute).not.toHaveBeenCalled();
  });
  it("does not expose a candidate if the checkpoint CAS fails",async()=>{
    const f=fixture();f.write.mockResolvedValueOnce(0);
    await expect(prepareOwnedStandaloneDraftDependencies(f.input)).rejects.toThrow();expect(f.control.row).toEqual(f.row);
  });
  it("reuses an authenticated unchanged lock with no Runner bootstrap",async()=>{
    const f=fixture(defaultEdits.slice(1));const result=await prepareOwnedStandaloneDraftDependencies(f.input);
    expect(result.dependencyMode).toBe("reused");expect(files(result.workspace).get("pnpm-lock.yaml")).toBe(lock);expect(f.execute).not.toHaveBeenCalled();
  });
  it("rejects missing, wrong-owner, stopped and mismatched execution scopes before bootstrap",async()=>{
    for(const mode of ["missing","wrong-owner","stopped","wrong-execution"]){
      const f=fixture();if(mode==="missing")f.control.active=false;if(mode==="stopped")f.control.errorCode="AGENT_EXECUTION_STOP_REQUESTED";
      await expect(prepareOwnedStandaloneDraftDependencies({...f.input,...(mode==="wrong-owner"?{access:{userId:"other",entitlements:[]}}:{}),...(mode==="wrong-execution"?{executionId:"12345678-1234-4234-8234-123456789abd"}:{})})).rejects.toThrow();expect(f.execute).not.toHaveBeenCalled();
    }
  });
  it("rejects a different approved digest, a stale revision, and a missing checkpoint",async()=>{
    const f=fixture();await expect(prepareOwnedStandaloneDraftDependencies({...f.input,approvedCheckpointSha256:"a".repeat(64)})).rejects.toThrow();
    await expect(prepareOwnedStandaloneDraftDependencies({...f.input,baseVersion:5})).rejects.toThrow();f.control.row=null;
    await expect(prepareOwnedStandaloneDraftDependencies(f.input)).rejects.toThrow();expect(f.execute).not.toHaveBeenCalled();
  });
  it("rejects a partial draft or ordinary agent checkpoint before resolving dependencies",async()=>{
    for(const override of [{observations:[]},{sourceScope:undefined}] as const){
      const f=fixture(defaultEdits,fixtureWorkspace(),override);await expect(prepareOwnedStandaloneDraftDependencies(f.input)).rejects.toThrow();expect(f.execute).not.toHaveBeenCalled();
    }
  });
  it("never silently reseals a forged saved dependency approval",async()=>{
    const f=fixture(defaultEdits,fixtureWorkspace("{}"));await expect(prepareOwnedStandaloneDraftDependencies(f.input)).rejects.toThrow();expect(f.execute).not.toHaveBeenCalled();
  });
  it("denies forbidden dependency control edits before Runner dispatch",async()=>{
    const f=fixture([{...defaultEdits[0]!,content:JSON.stringify({...JSON.parse(pkg),scripts:{build:"arbitrary command"}})}]);await expect(prepareOwnedStandaloneDraftDependencies(f.input)).rejects.toThrow();expect(f.execute).not.toHaveBeenCalled();
  });
  it("rejects stale Runner results",async()=>{
    const f=fixture();f.execute.mockImplementationOnce(async({request})=>({ok:true,result:{protocolVersion:1,operation:"dependency-lock-bootstrap",buildProjectId:request.buildProjectId,sourceVersion:5,output:{path:"pnpm-lock.yaml",content:lock}}}));
    await expect(prepareOwnedStandaloneDraftDependencies(f.input)).rejects.toThrow();expect(f.execute).toHaveBeenCalledOnce();
  });
  it("does not return prepared evidence after source drift, Stop, or checkpoint replacement during IO",async()=>{
    for(const mode of ["source","stop","checkpoint"]){
      const f=fixture();f.execute.mockImplementationOnce(async({request})=>{
        if(mode==="source")f.read.mockResolvedValueOnce({...f.project,sourceVersion:5});if(mode==="stop")f.control.errorCode="AGENT_EXECUTION_STOP_REQUESTED";if(mode==="checkpoint")f.control.row=null;
        return {ok:true,result:{protocolVersion:1,operation:"dependency-lock-bootstrap",buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion,output:{path:"pnpm-lock.yaml",content:lock}}};
      });await expect(prepareOwnedStandaloneDraftDependencies(f.input)).rejects.toThrow();expect(f.execute).toHaveBeenCalledOnce();
    }
  });
});

const attemptId="12345678-1234-4234-8234-123456789abd";
const migrationEdits=[...defaultEdits,{path:"prisma.config.ts",content:'export default {schema:"prisma/schema.prisma",migrations:{path:"prisma/migrations"}};',create:true}];
function migrationFixture(edits=migrationEdits,verificationPlan?:ReturnType<typeof parseStandaloneDraftVerificationPlan>){
 const f=fixture(edits,fixtureWorkspace(),verificationPlan?{observations:[{action:"standalone-draft-prepared",arguments:{draftSha256:candidateCommitRequestDigest([...edits].sort((a,b)=>a.path.localeCompare(b.path)))},response:{state:"unverified-draft",summary:"Inventory draft",stagedFileCount:edits.length,verificationPlan}}]}:undefined);
 const control={prior:false,run:false,project:true,receiptDrift:false,journalDrift:false,stopAfterAllocate:false,stopAfterDispatch:false,dispatchError:false,expired:false,resourceDrift:false,duplicate:false};
 let admitted:VerificationDatabaseScope|undefined;
 let succeededMeta:Record<string,unknown>|undefined;
 const project=vi.fn(async()=>control.project?{id:scope.buildProjectId}:null);
 const expiry=Date.now()+60_000;
 const resource=vi.fn(async()=>control.prior?{id:admitted?"resource-new":"resource-existing",status:"ready",providerRef:"a".repeat(32),config:{schemaVersion:1,environment:"verification",ownerId:scope.userId,allocationId:"a".repeat(32),attemptId,sourceVersion:scope.sourceVersion,snapshotSha256:control.resourceDrift?"b".repeat(64):admitted?.snapshotSha256,expiresAtMs:control.expired?1:expiry,clusterSystemId:"123"}}:null);
 const run=vi.fn(async({select}:{select:{id?:boolean;meta?:boolean};where?:{id?:string}})=>select.meta?(succeededMeta?{meta:succeededMeta}:null):control.run?{id:attemptId}:null);
 Object.assign(f.input.client,{buildProject:{findFirst:project},buildResource:{findFirst:resource,findMany:async()=>{const r=await resource();return r?(control.duplicate?[r,r]:[r]):[];}},buildRun:{findFirst:run}});
 migration.admin.mockReturnValue({fence:{applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"},connect:vi.fn()});
 migration.verify.mockResolvedValue(undefined);migration.journal.mockReturnValue({});
 migration.allocate.mockImplementation(async({scope:s,authorize}:{scope:VerificationDatabaseScope;authorize(s:VerificationDatabaseScope):Promise<boolean>})=>{
  expect(await authorize(s)).toBe(true);expect(await authorize({...s,attemptId:executionId})).toBe(false);admitted=s;
  control.prior=true;if(control.stopAfterAllocate)f.control.active=false;
  return {state:"ready",resourceId:"resource-new"};
 });
 migration.dispatch.mockImplementation(async({ownerId,attemptId:id,request}:{ownerId:string;attemptId:string;request:ProductionBuildJobRequestV1})=>{
  if(control.dispatchError)throw Error("fixture transport failure");
  const digest=createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:request.binaryFiles??[]})).digest("hex");
  expect(admitted).toMatchObject({ownerId,attemptId:id,snapshotSha256:digest,sourceVersion:request.sourceVersion,projectId:request.buildProjectId});
  const history=request.files.filter(x=>x.path.endsWith("/migration.sql")).map(x=>({name:x.path.split("/")[2],checksum:createHash("sha256").update(x.content).digest("hex")}));
  succeededMeta={kind:"zoebuild-verification-migration-v1",ownerId,resourceId:"resource-new",snapshotSha256:digest,bindingFingerprint:"a".repeat(64),history:control.journalDrift?[]:history};
  control.run=true;if(control.stopAfterDispatch)f.control.active=false;
  return {state:"migration-history-verified",projectId:request.buildProjectId,sourceVersion:request.sourceVersion,attemptId:id,snapshotSha256:control.receiptDrift?"b".repeat(64):digest};
 });
 const assertDatabaseAuthorization=vi.fn(async()=>{});
 const plan=()=>prepareOwnedStandaloneDraftMigration({...f.input,approvedCheckpointSha256:f.control.row!.contentSha256,assertDatabaseAuthorization});
 const enable=(digest:string)=>{vi.stubEnv("NODE_ENV","development");vi.stubEnv("DATABASE_URL","postgresql://test:fixture@127.0.0.1:55432/learnoir_db?schema=public");vi.stubEnv("ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET","s".repeat(48));vi.stubEnv("ZOEBUILD_STANDALONE_DRAFT_PILOT_SCOPE",`${scope.userId}:${scope.buildProjectId}:${scope.sourceVersion}`);vi.stubEnv("ZOEBUILD_APP_DB_VERIFICATION_PILOT_SCOPE",`${scope.buildProjectId}:${scope.sourceVersion}:${attemptId}:${digest}`);};
 return {...f,migrationControl:control,plan,enable,resource,run,projectLookup:project,assertDatabaseAuthorization};
}
describe("GEN9F-C private candidate-bound migration bridge",()=>{
 beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("ZOEBUILD_APP_DB_VERIFICATION_PILOT_SCOPE",undefined);});
 it("refuses database allocation when the current plan changes after preparation",async()=>{const f=migrationFixture(),p=await f.plan();f.enable(p.snapshotSha256);f.assertDatabaseAuthorization.mockRejectedValue(Error("plan revoked"));await expect(p.executeScopedMigration(attemptId)).rejects.toThrow();expect(migration.allocate).not.toHaveBeenCalled();expect(migration.dispatch).not.toHaveBeenCalled();});
 it("does not issue a development migration ticket before exact runtime verification",async()=>{const f=migrationFixture(),p=await f.plan();f.enable(p.snapshotSha256);await expect(p.issueScopedDevelopmentMigration(attemptId,[],executionId)).rejects.toThrow();expect(migration.allocate).not.toHaveBeenCalled();expect(migration.dispatch).not.toHaveBeenCalled();});
 it("prepares an exact signed request without database allocation and accepts only migration-history evidence",async()=>{
  const f=migrationFixture(),original=structuredClone(f.project);const p=await f.plan();
  expect(p).toMatchObject({state:"migration-candidate-unverified",migrationCount:1,initialDevelopmentEligible:true,checkpointSha256:f.control.row!.contentSha256});
  expect(migration.allocate).not.toHaveBeenCalled();expect(migration.dispatch).not.toHaveBeenCalled();
  f.enable(p.snapshotSha256);const result=await p.executeScopedMigration(attemptId);
  expect(result).toMatchObject({state:"migration-history-verified-unpromoted",attemptId,snapshotSha256:p.snapshotSha256,resourceId:"resource-new"});
  expect(migration.allocate).toHaveBeenCalledOnce();expect(migration.dispatch).toHaveBeenCalledOnce();
  const request=migration.dispatch.mock.calls[0]![0].request as ProductionBuildJobRequestV1;
  const map=new Map(request.files.map(f=>[f.path,f.content]));
  expect(map.get(schemaPath)).toBe(defaultEdits[1]!.content);expect(map.get("prisma.config.ts")).toBe(migrationEdits.at(-1)!.content);
  verifyProjectDependencies({projectId:scope.buildProjectId,packageJson:map.get("package.json")!,lockfile:map.get("pnpm-lock.yaml")!,approval:map.get("zoebuild-dependency-approval.json")!,secret});
  expect(f.project).toEqual(original);expect(f.readRetained().state.standaloneDependencyPreparation?.snapshotSha256).toBe(p.snapshotSha256);expect(JSON.stringify(result)).not.toContain("DATABASE_URL");
  await expect(p.executeScopedMigration(attemptId)).rejects.toThrow();expect(migration.dispatch).toHaveBeenCalledOnce();
 });
 it("recovers a succeeded exact journal after reconnect without allocating or dispatching again",async()=>{
  const f=migrationFixture(),p=await f.plan();f.enable(p.snapshotSha256);expect(await p.observeScopedMigration(attemptId)).toBeNull();
  await p.executeScopedMigration(attemptId);const resumed=await f.plan();expect(resumed.snapshotSha256).toBe(p.snapshotSha256);
  expect(await resumed.observeScopedMigration(attemptId)).toMatchObject({state:"migration-history-verified-unpromoted",attemptId,resourceId:"resource-new",snapshotSha256:p.snapshotSha256});
  expect(f.execute).toHaveBeenCalledOnce();expect(migration.allocate).toHaveBeenCalledOnce();expect(migration.dispatch).toHaveBeenCalledOnce();
 });
 it("rejects ambiguous, expired and differently bound retained attempts during observation",async()=>{
  for(const mode of ["dispatchError","expired","resourceDrift","duplicate"] as const){
   const f=migrationFixture(),p=await f.plan();f.enable(p.snapshotSha256);f.migrationControl[mode]=true;
   if(mode==="dispatchError")await expect(p.executeScopedMigration(attemptId)).rejects.toThrow();else await p.executeScopedMigration(attemptId);
   const resumed=await f.plan();await expect(resumed.observeScopedMigration(attemptId)).rejects.toThrow("APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
  }expect(migration.dispatch).toHaveBeenCalledTimes(4);
 });
 it("rejects missing or weak authority credentials and malformed attempts before allocation",async()=>{
  const f=migrationFixture(),p=await f.plan();vi.stubEnv("ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET",undefined);await expect(p.executeScopedMigration(attemptId)).rejects.toThrow();
  vi.stubEnv("ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET","short");await expect(p.executeScopedMigration(attemptId)).rejects.toThrow();
  f.enable(p.snapshotSha256);await expect(p.executeScopedMigration("invalid")).rejects.toThrow();expect(migration.admin).not.toHaveBeenCalled();expect(migration.allocate).not.toHaveBeenCalled();
 });
 it("denies loss of the exact owned project before allocating or dispatching",async()=>{
  const f=migrationFixture(),p=await f.plan();f.enable(p.snapshotSha256);
  f.migrationControl.project=false;
  await expect(p.executeScopedMigration(attemptId)).rejects.toThrow();expect(migration.allocate).not.toHaveBeenCalled();expect(migration.dispatch).not.toHaveBeenCalled();
 });
 it("rejects missing Prisma inputs and unsupported native tool versions",async()=>{
  for(const edits of [defaultEdits,migrationEdits.filter(e=>!e.path.endsWith("/migration.sql")),migrationEdits.map(e=>e.path==="package.json"?{...e,content:e.content.replace("7.8.0","7.0.0")}:e)]){
   await expect(migrationFixture(edits).plan()).rejects.toThrow();
  }expect(migration.allocate).not.toHaveBeenCalled();
 });
 it("denies stale checkpoint, stopped execution, and wrong operator fixture before allocation",async()=>{
  for(const mode of ["checkpoint","stop","project"]){const f=migrationFixture(),p=await f.plan();f.enable(p.snapshotSha256);
   if(mode==="checkpoint")f.control.row=null;if(mode==="stop")f.control.active=false;if(mode==="project")f.migrationControl.project=false;
   await expect(p.executeScopedMigration(attemptId)).rejects.toThrow();
  }expect(migration.allocate).not.toHaveBeenCalled();
 });
 it("never replays a retained allocation or migration run",async()=>{
  for(const mode of ["prior","run"] as const){const f=migrationFixture(),p=await f.plan();f.enable(p.snapshotSha256);f.migrationControl[mode]=true;
   await expect(p.executeScopedMigration(attemptId)).rejects.toThrow("APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
  }expect(migration.allocate).not.toHaveBeenCalled();expect(migration.dispatch).not.toHaveBeenCalled();
 });
 it("checks active execution again after allocation before dispatch",async()=>{
  const f=migrationFixture(),p=await f.plan();f.enable(p.snapshotSha256);f.migrationControl.stopAfterAllocate=true;
  await expect(p.executeScopedMigration(attemptId)).rejects.toThrow("APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");expect(migration.dispatch).not.toHaveBeenCalled();expect(f.migrationControl.prior).toBe(true);
 });
 it("keeps ambiguous dispatches, mismatched receipts and missing history unpromoted",async()=>{
  for(const mode of ["dispatchError","receiptDrift","journalDrift","stopAfterDispatch"] as const){const f=migrationFixture(),p=await f.plan();f.enable(p.snapshotSha256);f.migrationControl[mode]=true;
   await expect(p.executeScopedMigration(attemptId)).rejects.toThrow("APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");expect(f.migrationControl.prior).toBe(true);await expect(p.executeScopedMigration(attemptId)).rejects.toThrow();
  }expect(migration.dispatch).toHaveBeenCalledTimes(4);
 });
 it("allows only one concurrent dispatch on the same private handle",async()=>{
  const f=migrationFixture(),p=await f.plan();f.enable(p.snapshotSha256);const settled=await Promise.allSettled([p.executeScopedMigration(attemptId),p.executeScopedMigration(attemptId)]);
  expect(settled.filter(x=>x.status==="fulfilled")).toHaveLength(1);expect(migration.allocate).toHaveBeenCalledOnce();expect(migration.dispatch).toHaveBeenCalledOnce();
 });
});

it("recovers exact succeeded runtime evidence without another dispatch, and blocks ambiguous runtime rows",async()=>{
 const draftPlan=parseStandaloneDraftVerificationPlan({browserChecks:[{op:"click",role:"button",name:"Add"},{op:"assert-text",text:"Inventory"}],readbackChecks:[{table:"Product",keyColumn:"id",keyValue:"synthetic",valueColumn:"name",value:"Expected"}]});
 const f=migrationFixture(migrationEdits,draftPlan),p=await f.plan();f.enable(p.snapshotSha256);await p.executeScopedMigration(attemptId);
 const checks=draftPlan.browserChecks,browserSha256=draftPlan.browserSha256;
 const plan=runtimeVerificationPlan(draftPlan);const old=f.run.getMockImplementation()!;
 const runtimeState:{row:({status:string;buildProjectId:string;sourceVersion:number;operation:string;provider:string;meta:Record<string,unknown>})|null}={row:null};
 f.run.mockImplementation(async(args:{select:{id?:boolean;meta?:boolean};where?:{id?:string}})=>args.where?.id===`runtime:${attemptId}`?runtimeState.row:old(args));
 const evidence={artifactSha256:"e".repeat(64),browserSha256,browserSteps:2,apiSha256:plan.apiSha256,apiSteps:0};
 migration.runtime.mockImplementation(async()=>{runtimeState.row={status:"succeeded",buildProjectId:scope.buildProjectId,sourceVersion:scope.sourceVersion,operation:"test",provider:"zoebuild-verification-runtime-v1",meta:{kind:"zoebuild-verification-runtime-v1",ownerId:scope.userId,resourceId:"resource-new",snapshotSha256:p.snapshotSha256,bindingFingerprint:"f".repeat(64),checkpointSha256:p.checkpointSha256,operationId:scope.operationId,executionId,browserSha256,apiSha256:plan.apiSha256,readbackSha256:plan.readbackSha256,readbackCount:1,evidence}};return {state:"database-runtime-readback-verified-unpromoted",artifactSha256:evidence.artifactSha256,functionalVerification:{planSha256:browserSha256,stepsPassed:2},privateApiVerification:null,readback:{readbackSha256:plan.readbackSha256,checksPassed:1}};});
 expect(await p.observeScopedRuntime(attemptId,checks)).toBeNull();expect(await p.executeScopedRuntime(attemptId,checks)).toMatchObject({state:"database-runtime-readback-verified-unpromoted",artifactSha256:evidence.artifactSha256});
 const resumed=await f.plan();expect(await resumed.executeScopedRuntime(attemptId,checks)).toMatchObject({state:"database-runtime-readback-verified-unpromoted"});
 vi.stubEnv("ZOEBUILD_STANDALONE_SOURCE_PROMOTION_SCOPE",undefined);
 await expect(resumed.saveScopedSourcePromotion(attemptId,[{op:"assert-text",text:"changed"}])).rejects.toThrow();expect(migration.sourceWriter).not.toHaveBeenCalled();
 const save=vi.fn().mockResolvedValue({sourceVersion:scope.sourceVersion+1,changed:true,workspaceChanged:true,updatedAt:new Date().toISOString()});migration.sourceWriter.mockReturnValue({saveOwnedBuildProjectSource:save});
 await expect(resumed.saveScopedSourcePromotion(attemptId,checks)).resolves.toMatchObject({state:"verified-source-saved",sourceVersion:scope.sourceVersion+1});expect(save).toHaveBeenCalledOnce();expect(migration.sourceWriter.mock.calls[0]![1].agentCommit.standalonePromotion.snapshotSha256).toBe(p.snapshotSha256);expect(migration.runtime).toHaveBeenCalledOnce();expect(migration.runtime).toHaveBeenCalledOnce();if(!runtimeState.row)throw Error("fixture not created");runtimeState.row={...runtimeState.row,status:"running"};await expect(resumed.executeScopedRuntime(attemptId,checks)).rejects.toThrow("APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");expect(migration.runtime).toHaveBeenCalledOnce();
});

it("resolves only the current encrypted paid plan for the exact active attempt",async()=>{
 const verificationPlan=parseStandaloneDraftVerificationPlan({browserChecks:[{op:"click",role:"button",name:"Save"},{op:"assert-text",text:"Saved"}],readbackChecks:[{table:"Product",keyColumn:"id",keyValue:"fixture",valueColumn:"name",value:"Expected"}]});
 const f=migrationFixture(migrationEdits,verificationPlan),p=await f.plan();f.enable(p.snapshotSha256);
 const identity={ownerId:scope.userId,projectId:scope.buildProjectId,sourceVersion:scope.sourceVersion,snapshotSha256:p.snapshotSha256};
 const id=approvedStandaloneMigrationAttempt({...identity,requested:true,resume:true})!;
 const original=f.query.getMockImplementation()!;let activeRows=[{id:executionId,operationId:scope.operationId}];
 f.query.mockImplementation(async(strings,...values)=>strings.join("?").includes('AS "operationId"')?activeRows as unknown as Awaited<ReturnType<typeof original>>:original(strings,...values));
 const lookup=vi.fn(async (_args:{where:{id:string}})=>null);
 Object.assign(f.input.client.buildRun,{findUnique:lookup});
 const read=()=>readActiveStandaloneRuntimePlan(f.input.client,{...identity,attemptId:id});
 expect(await read()).toMatchObject({executionId,operationId:scope.operationId,checkpointSha256:p.checkpointSha256,plan:runtimeVerificationPlan(verificationPlan)});
 expect(lookup).toHaveBeenCalledWith({where:{id:`runtime:${id}`}});
 lookup.mockRejectedValueOnce(Error("fixture journal unavailable"));expect(await read()).toBeNull();
 expect(await readActiveStandaloneRuntimePlan(f.input.client,{...identity,attemptId:attemptId})).toBeNull();
 expect(await readActiveStandaloneRuntimePlan(f.input.client,{...identity,ownerId:"other",attemptId:id})).toBeNull();
 activeRows=[...activeRows,...activeRows];expect(await read()).toBeNull();activeRows=[activeRows[0]!];
 f.control.errorCode="AGENT_EXECUTION_STOP_REQUESTED";expect(await read()).toBeNull();f.control.errorCode=null;
 f.control.row=null;expect(await read()).toBeNull();
});
