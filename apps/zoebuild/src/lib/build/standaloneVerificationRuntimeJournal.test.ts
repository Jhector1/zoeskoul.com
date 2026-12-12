import {standaloneRenderSmokeEvidence,STANDALONE_SKIPPED_READBACK_SHA256} from "@zoeskoul/build-executor-contracts";
import {describe,it,expect,vi} from "vitest";
vi.mock("server-only",()=>({}));
const database="zb_"+"c".repeat(40);
vi.mock("@zoeskoul/db",()=>({deriveAppDatabaseNames:()=>({database,migrationRole:database+"_m",runtimeRole:database+"_r"})}));
import {CLOSED_RUNTIME_RELAY_FAILURE,closeVerificationRelayFailure,parseRuntimeRelayFailure,claimVerificationRuntime,completeVerificationRuntime,parseRuntimeEvidence,parseRuntimeBrowserRejection,rejectVerificationRuntime,runtimeVerificationPlan,verificationRuntimeRunning,type RuntimeEvidence} from "./standaloneVerificationRuntimeJournal";
import {createStandaloneRenderSmokePlan,parseStandaloneDraftVerificationPlan} from "./standaloneDraftVerificationPlan";
const scope={executionId:"12345678-1234-4234-8234-123456789abd",checkpointSha256:"d".repeat(64),operationId:"zb:edit:project:fixture",ownerId:"owner",projectId:"project",sourceVersion:2,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:"a".repeat(64),resourceId:"resource",bindingFingerprint:"b".repeat(64)};
const raw={browserChecks:[{op:"click",role:"button",name:"Save"},{op:"assert-text",text:"Saved"}],readbackChecks:[{table:"Product",keyColumn:"id",keyValue:"synthetic-id",valueColumn:"quantity",value:"17"}]};
const draftPlan=parseStandaloneDraftVerificationPlan(raw);
const evidence={artifactSha256:"3".repeat(64),browserSha256:draftPlan.browserSha256,browserSteps:2,apiSha256:null,apiSteps:0};
function fixture(){let row:{status:string;meta:unknown}|null=null;const create=vi.fn(async({data}:{data:{id:string;status:string;meta:unknown}})=>{if(row)throw Error("duplicate");row={status:data.status,meta:data.meta};return {id:data.id};});const findFirst=vi.fn(async({where}:{where:{id:string;status:string;meta:{equals:unknown}}})=>row&&row.status===where.status&&JSON.stringify(row.meta)===JSON.stringify(where.meta.equals)?{id:where.id}:null);const updateMany=vi.fn(async({where,data}:{where:{status:string;meta:{equals:unknown}};data:{status:string;meta:unknown}})=>{if(!row||row.status!==where.status||JSON.stringify(row.meta)!==JSON.stringify(where.meta.equals))return {count:0};row={status:data.status,meta:data.meta};return {count:1};});const client={buildRun:{create,findFirst,updateMany}} as unknown as Parameters<typeof claimVerificationRuntime>[0];const query=vi.fn(async(sql:string,_values?:unknown[])=>{if(sql.includes("pg_control_system"))return {rows:[{db:database,sid:"123",writable:true,direct:true,admin:true}]};if(sql.includes("pg_stat_activity"))return {rows:[{active:"0"}]};if(sql.includes("pg_attribute"))return {rows:[{name:"id"},{name:"quantity"}]};if(sql.startsWith("SELECT "))return {rows:[{value:"17"}]};return {rows:[]};});const admin={fence:{applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"},connect:async<T>(_db:string,work:(s:{query:typeof query})=>Promise<T>)=>work({query})};return {client,query,admin,create,findFirst,updateMany};}
const plan=()=>runtimeVerificationPlan(draftPlan);
const complete=(f:ReturnType<typeof fixture>,v:RuntimeEvidence=evidence)=>completeVerificationRuntime(f.client,scope,plan(),v,f.admin,database,"d".repeat(32),async()=>true);
describe("Private runtime journal and independent readback",()=>{
 it("rejects unsafe or tampered plans and evidence extras",()=>{expect(()=>runtimeVerificationPlan({...draftPlan,readbackChecks:[{...draftPlan.readbackChecks[0]!,table:"Product;DROP"}]})).toThrow();expect(()=>runtimeVerificationPlan({...draftPlan,browserSha256:""})).toThrow();expect(parseRuntimeEvidence({...evidence,sql:"SELECT 1"})).toBeNull();expect(parseRuntimeEvidence(evidence)).toEqual(evidence);});
 it("claims once durably and only completes after restricted readback",async()=>{const f=fixture();await claimVerificationRuntime(f.client,scope,plan());await expect(claimVerificationRuntime(f.client,scope,plan())).rejects.toThrow();expect(await verificationRuntimeRunning(f.client,scope,plan())).toBe(true);expect(await complete(f)).toEqual({readbackSha256:plan().readbackSha256,checksPassed:1});expect(f.query).toHaveBeenCalledWith("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");expect(f.query).toHaveBeenCalledWith(`SET LOCAL ROLE "${database}_r"`);expect(f.query).toHaveBeenCalledWith('SELECT "quantity"::pg_catalog.text AS value FROM ONLY public."Product" WHERE "id"::pg_catalog.text=$1 LIMIT 2',["synthetic-id"]);expect(f.query).toHaveBeenLastCalledWith("ROLLBACK");expect(await verificationRuntimeRunning(f.client,scope,plan())).toBe(false);await expect(complete(f)).rejects.toThrow();});
 it("refuses mismatched evidence without querying database",async()=>{const f=fixture();await claimVerificationRuntime(f.client,scope,plan());await expect(complete(f,{...evidence,apiSha256:"f".repeat(64)})).rejects.toThrow();expect(f.query).not.toHaveBeenCalled();});
 it("fails closed on wrong stored value and active sessions",async()=>{const f=fixture();await claimVerificationRuntime(f.client,scope,plan());const original=f.query.getMockImplementation()!;f.query.mockImplementation(async(sql,values)=>sql.startsWith('SELECT "quantity"')?{rows:[{value:"wrong"}]}:original(sql,values));await expect(complete(f)).rejects.toThrow();expect(f.query).toHaveBeenLastCalledWith("ROLLBACK");expect(f.updateMany).not.toHaveBeenCalled();f.query.mockImplementation(async(sql,values)=>sql.includes("pg_stat_activity")?{rows:[{active:"1"}]}:original(sql,values));await expect(complete(f)).rejects.toThrow();expect(f.updateMany).not.toHaveBeenCalled();});
});

it("records exact terminal browser rejection with no active roles and cannot turn failure into success",async()=>{
 const f=fixture(),rejection={artifactSha256:evidence.artifactSha256,browserSha256:evidence.browserSha256,failedStep:0};
 expect(parseRuntimeBrowserRejection({...rejection,body:"secret"})).toBeNull();expect(parseRuntimeBrowserRejection({...rejection,failedStep:16})).toBeNull();
 await claimVerificationRuntime(f.client,scope,plan());
 const reject=(value=rejection)=>rejectVerificationRuntime(f.client,scope,plan(),value,f.admin,database,"d".repeat(32),async()=>true);
 await expect(reject({...rejection,browserSha256:"f".repeat(64)})).rejects.toThrow();expect(f.query).not.toHaveBeenCalled();
 const original=f.query.getMockImplementation()!;f.query.mockImplementation(async(sql,values)=>sql.includes("pg_stat_activity")?{rows:[{active:"1"}]}:original(sql,values));
 await expect(reject()).rejects.toThrow();expect(f.updateMany).not.toHaveBeenCalled();f.query.mockImplementation(original);
 await reject();expect(f.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({status:"failed",meta:expect.objectContaining({rejection})})}));
 await expect(reject()).rejects.toThrow();await expect(complete(f)).rejects.toThrow();expect(await verificationRuntimeRunning(f.client,scope,plan())).toBe(false);
});

it("binds browser-only evidence to exact scope and still requires independent SQL readback",async()=>{
 const p=runtimeVerificationPlan(draftPlan),f=fixture(),v=evidence;
 const unexpectedApi={...v,apiSha256:"2".repeat(64),apiSteps:6};
 expect(p.apiSha256).toBeNull();expect(parseRuntimeEvidence(v)).toEqual(v);
 expect(parseRuntimeEvidence({...v,apiSteps:1})).toBeNull();expect(parseRuntimeEvidence({...unexpectedApi,apiSteps:0})).toBeNull();
 await claimVerificationRuntime(f.client,scope,p);
 await expect(completeVerificationRuntime(f.client,scope,p,unexpectedApi,f.admin,database,"d".repeat(32),async()=>true)).rejects.toThrow();expect(f.query).not.toHaveBeenCalled();
 await expect(completeVerificationRuntime(f.client,scope,p,v,f.admin,database,"d".repeat(32),async()=>true)).resolves.toMatchObject({checksPassed:1});
 expect(f.query).toHaveBeenCalledWith('SELECT "quantity"::pg_catalog.text AS value FROM ONLY public."Product" WHERE "id"::pg_catalog.text=$1 LIMIT 2',["synthetic-id"]);
});

it("never reuses a running runtime journal across execution or checkpoint changes",async()=>{const f=fixture();await claimVerificationRuntime(f.client,scope,plan());for(const changed of [{executionId:"other"},{checkpointSha256:"e".repeat(64)},{operationId:"other"}]){expect(await verificationRuntimeRunning(f.client,{...scope,...changed},plan())).toBe(false);await expect(completeVerificationRuntime(f.client,{...scope,...changed},plan(),evidence,f.admin,database,"d".repeat(32),async()=>true)).rejects.toThrow();}await expect(complete(f,{...evidence,browserSteps:1})).rejects.toThrow();expect(f.query).not.toHaveBeenCalled();});

it("accepts only source-free failure observations at the durable journal boundary",()=>{
 const rejection={artifactSha256:evidence.artifactSha256,browserSha256:evidence.browserSha256,failedStep:0};
 const observation={route:"/",cookieCount:1,pendingRpc:0,rpcResponses:2,postSuccess:1,postFailure:0,lastRpcStatus:200};
 expect(parseRuntimeBrowserRejection({...rejection,observation})).toEqual({...rejection,observation});
 expect(parseRuntimeBrowserRejection({...rejection,observation:{...observation,cookie:"secret"}})).toBeNull();
});

it("closes only an exact relay failure with zero active roles and no success receipt",async()=>{
 const f=fixture(),failure={artifactSha256:evidence.artifactSha256,browserSha256:evidence.browserSha256,code:"BROWSER_RELAY_FAILURE" as const};
 expect(parseRuntimeRelayFailure({...failure,body:"private"})).toBeNull();
 await claimVerificationRuntime(f.client,scope,plan());
 const close=(v=failure)=>closeVerificationRelayFailure(f.client,scope,plan(),v,f.admin,database,"d".repeat(32),async()=>true);
 await expect(close({...failure,browserSha256:"f".repeat(64)})).rejects.toThrow();expect(f.query).not.toHaveBeenCalled();
 const original=f.query.getMockImplementation()!;f.query.mockImplementation(async(sql,values)=>sql.includes("pg_stat_activity")?{rows:[{active:"1"}]}:original(sql,values));
 await expect(close()).rejects.toThrow();expect(f.updateMany).not.toHaveBeenCalled();f.query.mockImplementation(original);
 await close();expect(f.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({status:"canceled",errorCode:CLOSED_RUNTIME_RELAY_FAILURE,meta:expect.objectContaining({relayFailure:failure})})}));
 await expect(close()).rejects.toThrow();await expect(complete(f)).rejects.toThrow();expect(await verificationRuntimeRunning(f.client,scope,plan())).toBe(false);
});


it("binds hybrid evidence to the same durable runtime claim and SQL readback",async()=>{
 const hybrid=runtimeVerificationPlan(draftPlan,true),f=fixture();
 await claimVerificationRuntime(f.client,scope,hybrid);
 expect(await verificationRuntimeRunning(f.client,scope,plan())).toBe(false);
 const completeHybrid=(v:RuntimeEvidence,authorize=async()=>true)=>completeVerificationRuntime(f.client,scope,hybrid,v,f.admin,database,"d".repeat(32),authorize);
 await expect(completeHybrid(evidence)).rejects.toThrow();expect(f.query).not.toHaveBeenCalled();
 expect(parseRuntimeEvidence({...evidence,commerceReadVerified:false})).toBeNull();
 const combined={...evidence,commerceReadVerified:true as const};
 let approvals=0;await expect(completeHybrid(combined,async()=>++approvals===1)).rejects.toThrow();expect(f.updateMany).not.toHaveBeenCalled();
 await expect(completeHybrid(combined)).resolves.toMatchObject({checksPassed:1});
 expect(f.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({status:"succeeded",meta:expect.objectContaining({commerceRequired:true,evidence:combined})})}));
 const ordinary=fixture();await claimVerificationRuntime(ordinary.client,scope,plan());await expect(complete(ordinary,combined)).rejects.toThrow();expect(ordinary.query).not.toHaveBeenCalled();
});

it("requires independent database connectivity and real rendering receipt; records business assertions skipped",async()=>{
 const f=fixture(),smoke=runtimeVerificationPlan(createStandaloneRenderSmokePlan());
 const e={...evidence,browserSha256:smoke.browserSha256,browserSteps:0,...standaloneRenderSmokeEvidence()};
 const original=f.query.getMockImplementation()!;
 const run=()=>completeVerificationRuntime(f.client,scope,smoke,e,f.admin,database,"d".repeat(32),async()=>true);
 await claimVerificationRuntime(f.client,scope,smoke);
 expect(await verificationRuntimeRunning(f.client,scope,plan())).toBe(false);
 for(const bad of [{...e,browserSteps:2},{...e,browserSmoke:"failed"},{...e,verificationMode:undefined},{...e,databaseConnectivity:undefined}])expect(parseRuntimeEvidence(bad)).toBeNull();
 await expect(completeVerificationRuntime(f.client,scope,smoke,evidence,f.admin,database,"d".repeat(32),async()=>true)).rejects.toThrow();
 expect(f.query).not.toHaveBeenCalled();
 f.query.mockImplementation(async(sql,values)=>sql.includes("AS role,current_database()")?{rows:[{value:"1",role:"wrong",db:database}]}:original(sql,values));
 await expect(run()).rejects.toThrow();expect(f.updateMany).not.toHaveBeenCalled();
 f.query.mockImplementation(async(sql,values)=>sql.includes("AS role,current_database()")?{rows:[{value:"1",role:database+"_r",db:database}]}:original(sql,values));
 await expect(run()).resolves.toEqual({readbackSha256:STANDALONE_SKIPPED_READBACK_SHA256,checksPassed:0,state:"skipped"});
 expect(f.query.mock.calls.some(([sql])=>sql.includes("FROM ONLY public."))).toBe(false);
 expect(f.query).toHaveBeenLastCalledWith("ROLLBACK");
 expect(f.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({status:"succeeded",meta:expect.objectContaining({verificationMode:"render-smoke-v1",evidence:e,readbackCount:0})})}));
 await expect(run()).rejects.toThrow();
});
