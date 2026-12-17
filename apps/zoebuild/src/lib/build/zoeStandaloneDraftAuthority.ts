import "server-only";
import type {PrismaClient} from "@zoeskoul/db";
import {createHash,createHmac} from "node:crypto";
import type {StandaloneDraftVerificationPlan} from "./standaloneDraftVerificationPlan";
import {verificationRuntimeBindingFingerprint,ordinaryMigrationRecoveryBinding,migrationRecoveryProof,RECONCILED_FENCED_MIGRATION} from "./standaloneVerificationMigrationJournal";
import {runtimeEvidenceMatchesPlan,parseRuntimeEvidence,parseRuntimeBrowserRejection,parseRuntimeRelayFailure,CLOSED_RUNTIME_RELAY_FAILURE,runtimeVerificationPlan} from "./standaloneVerificationRuntimeJournal";

type Env=Readonly<Record<string,string|undefined>>;
type Scope=Readonly<{ownerId:string;projectId:string;sourceVersion:number}>;
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const ATTEMPT=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA=/^[0-9a-f]{64}$/;
export const RECONCILED_SYNTHETIC_DEBUG="APP_DATABASE_SYNTHETIC_DEBUG_EXPIRED_RECONCILED";
/** A selected command is an unknown outcome, not a successful browser action.
 * Preserve its operation and digest; only the paired expired-runtime journal
 * may authorize a fresh isolated attempt. No command body is reconstructed. */
export function isRecoverableSyntheticSelection(meta:Record<string,unknown>,reconciled:boolean):boolean {
 if(typeof meta.sequence!=="number"||!Number.isSafeInteger(meta.sequence)||meta.sequence<0||meta.sequence>=192||meta.ordinal!==meta.sequence||typeof meta.requestSha256!=="string"||!SHA.test(meta.requestSha256))return false;
 if(meta.phase==="selecting")return !("commandSha256" in meta)&&!("operation" in meta)&&!("reconciledOutcome" in meta);
 return meta.phase==="selected"&&typeof meta.operation==="string"&&["navigate","assert-route","click","assert-role","fill","select","assert-text","assert-value","snapshot","screenshot","reload","close","press","resize","scroll","wait"].includes(meta.operation)&&typeof meta.commandSha256==="string"&&SHA.test(meta.commandSha256)&&(reconciled?meta.reconciledOutcome==="unknown":!("reconciledOutcome" in meta));
}

export function syntheticBrowserDebugAttemptId(parent:string){
 if(!ATTEMPT.test(parent))throw Error("APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
 const h=createHash("sha256").update(JSON.stringify(["zoebuild-synthetic-browser-debug-v1",parent]),"utf8").digest("hex");
 return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
}
/** Canonical standalone source admission. Ownership, current revision and
 * metered execution are independently rechecked by callers. */
export function standaloneDraftEnabled(scope:Scope,env:Env=process.env):boolean {
 void env;
 return ID.test(scope.ownerId)&&ID.test(scope.projectId)&&Number.isSafeInteger(scope.sourceVersion)&&scope.sourceVersion>=0;
}

function canonicalAttempt(scope:Scope,snapshotSha256:string,purpose:"verification"|"development",env:Env,planAttemptSha256?:string,recoveryGeneration=0):string|null {
 const secret=env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET;
 if(!Number.isSafeInteger(recoveryGeneration)||recoveryGeneration<0||!standaloneDraftEnabled(scope,env)||!SHA.test(snapshotSha256)||(planAttemptSha256!==undefined&&!SHA.test(planAttemptSha256))||typeof secret!=="string"||secret.length<32)return null;
 const hex=createHmac("sha256",secret).update(`${purpose}\0${scope.ownerId}\0${scope.projectId}\0${scope.sourceVersion}\0${snapshotSha256}${planAttemptSha256===undefined?"":`\0browser-plan\0${planAttemptSha256}`}${recoveryGeneration===0?"":`\0reconciled-runtime\0${recoveryGeneration}`}`).digest("hex");
 return `${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-${((parseInt(hex[16]!,16)&3)|8).toString(16)}${hex.slice(17,20)}-${hex.slice(20,32)}`;
}
/** Re-read the exact authenticated private project and saved revision at every
 * asynchronous boundary. Attempt IDs, signed tickets and journals separately
 * authorize compiler, database and runtime operations. */
export async function readStandaloneDraftProject(client:Pick<PrismaClient,"buildProject"|"codeProject"|"buildRun"|"zoeBuildChatMessage">,scope:Scope,env:Env=process.env):Promise<boolean>{
 if(!standaloneDraftEnabled(scope,env))return false;
 if(scope.sourceVersion===0&&!await (await import("./initialWorkspaceAuthority")).readActiveInitialWorkspaceExecution(client,{ownerId:scope.ownerId,buildProjectId:scope.projectId}))return false;
 const row=await client.buildProject.findFirst({where:{id:scope.projectId,stackId:"tanstack-start-v1",status:"draft",codeProject:{ownerId:scope.ownerId,visibility:"private",scopeKind:"personal",archivedAt:null,currentVersion:scope.sourceVersion}},select:{id:true}});
 return row?.id===scope.projectId&&standaloneDraftEnabled(scope,env);
}

/** A managed development database is durable application architecture, not a
 * prompt classification. Any subsequent edit must remain on the standalone
 * verification lifecycle so its database identity, migration history and data
 * preservation checks cannot be bypassed by a styling-only request. */
export async function readStandaloneApplicationIdentity(
 client:Pick<PrismaClient,"buildProject">,scope:Scope,env:Env=process.env,
):Promise<boolean>{
 if(!standaloneDraftEnabled(scope,env)||scope.sourceVersion<1)return false;
 const row=await client.buildProject.findFirst({
  where:{id:scope.projectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId:scope.ownerId,visibility:"private",scopeKind:"personal",archivedAt:null,currentVersion:scope.sourceVersion}},
  select:{id:true,resources:{where:{type:"database",provider:"zoebuild-independent-postgres-v1",status:{not:"deleted"},config:{path:["environment"],equals:"development"}},select:{id:true},take:2}},
 });
 return row?.id===scope.projectId && row.resources.length>0;
}
export function selectStandaloneDraftLane(input:Scope & Readonly<{
 requested:boolean;resume:boolean;storedScope:"none"|"ordinary"|"standalone-draft";
 metered:boolean;fixture:boolean;incompatible:boolean;existingApplication?:boolean;
}>,env:Env=process.env):"ordinary"|"standalone"|"denied" {
 const selected=input.requested||input.storedScope==="standalone-draft"||input.existingApplication===true;
 if(!selected)return "ordinary";
 if(input.storedScope==="ordinary" || (input.resume&&input.storedScope!=="standalone-draft") ||
    (!input.requested&&!input.resume&&input.existingApplication!==true) || !input.metered || !input.fixture || input.incompatible ||
    !standaloneDraftEnabled(input,env))return "denied";
 return "standalone";
}
/** An explicit owner resume requests DDL, but only the existing operator scope
 * can authorize the exact candidate. A digest mismatch never allocates. */
export function approvedStandaloneMigrationAttempt(input:Scope & Readonly<{snapshotSha256:string;requested:boolean;resume:boolean;planAttemptSha256?:string;recoveryGeneration?:number}>,env:Env=process.env):string|null {
 if(!input.requested||!input.resume)return null;
 return canonicalAttempt(input,input.snapshotSha256,"verification",env,input.planAttemptSha256,input.recoveryGeneration);
}

/** Initial editor apply is distinct from verification. Operator chooses both
 * attempts; only the explicit owner's resume can request the initial DDL/save. */
export function approvedStandaloneDevelopmentApplyAttempt(input:Scope & Readonly<{snapshotSha256:string;verificationAttemptId:string;requested:boolean;resume:boolean;planAttemptSha256?:string;recoveryGeneration?:number}>,env:Env=process.env):string|null {
 const verification=approvedStandaloneMigrationAttempt(input,env);
 if(!verification||verification!==input.verificationAttemptId)return null;
 const development=canonicalAttempt(input,input.snapshotSha256,"development",env);
 return development&&development!==verification?development:null;
}

/** Structural compiler identity check, not an ownership or dispatch grant.
 * The private bridge must separately recheck the owned signed checkpoint. */
export function standaloneCompilerIdentityValid(input:Scope & Readonly<{snapshotSha256:string;attemptId:string}>,env:Env=process.env):boolean {
 return standaloneDraftEnabled(input,env)&&SHA.test(input.snapshotSha256)&&ATTEMPT.test(input.attemptId);
}
/** Plan selection is private and candidate-bound. The caller supplies the
 * plan read from the authenticated, dependency-sealed checkpoint, never JSON
 * from an HTTP request. Separate execution and ownership fences remain mandatory. */
export function approvedStandaloneRuntimePlan(input:Scope & Readonly<{snapshotSha256:string;attemptId:string;requested:boolean;resume:boolean;recoveryGeneration?:number}>,bound:Readonly<{snapshotSha256:string;plan:StandaloneDraftVerificationPlan;planAttemptSha256?:string;commerceRequired?:true}>|null,env:Env=process.env){
 if(!bound||bound.snapshotSha256!==input.snapshotSha256||(bound.planAttemptSha256!==undefined&&bound.planAttemptSha256!==bound.plan.browserSha256))return null;
 const attempt=approvedStandaloneMigrationAttempt({...input,planAttemptSha256:bound.planAttemptSha256},env);
 if(!attempt||attempt!==input.attemptId)return null;
 try{runtimeVerificationPlan(bound.plan,bound.commerceRequired);return bound.plan.browserChecks;}catch{return null;}
}

/** Only a funded explicit resume of the exact prepared task may reopen a
 * terminal rejected browser verification. The journal is independently checked. */
export function approvedStandaloneBrowserRepair(input:Scope & Readonly<{snapshotSha256:string|undefined;requested:boolean;resume:boolean;metered:boolean;funding:"paid"|"free_generation"|undefined;recoveryGeneration?:number}>,bound:Readonly<{snapshotSha256:string;plan:StandaloneDraftVerificationPlan;planAttemptSha256?:string;commerceRequired?:true}>|null,env:Env=process.env){
 if(!input.metered||(input.funding!=="paid"&&input.funding!=="free_generation")||!input.snapshotSha256)return null;
 const candidate={...input,snapshotSha256:input.snapshotSha256};
 const attemptId=approvedStandaloneMigrationAttempt({...candidate,planAttemptSha256:bound?.planAttemptSha256},env);
 if(!attemptId||!bound||bound.plan.format!==1)return null;
 const checks=approvedStandaloneRuntimePlan({...candidate,attemptId},bound,env);
 if(!checks)return null;
 try{return Object.freeze({attemptId,snapshotSha256:candidate.snapshotSha256,checks,plan:runtimeVerificationPlan(bound.plan,bound.commerceRequired),funding:input.funding});}catch{return null;}
}

export const RECONCILED_EXPIRED_RUNTIME="APP_DATABASE_VERIFICATION_EXPIRED_RUNTIME_RECONCILED";
export const RECONCILED_FENCED_RUNTIME="APP_DATABASE_VERIFICATION_FENCED_RUNTIME_RECONCILED";
export const VERIFICATION_RECOVERY_FENCE="runner-quiescent-postgres-nologin-v1";
/** A terminal reconciled unknown outcome or an expired, exact successful runtime
 * can advance the HMAC identity. A fresh attempt re-verifies the retained plan;
 * this selector never extends credentials or grants permission to replay a run.
 * Called independently by the editor, active runtime authority and promotion. */
export async function resolveStandaloneRecoveryGeneration(client:Pick<PrismaClient,"buildRun"|"buildResource">,input:Scope & Readonly<{snapshotSha256:string;operationId:string}>,bound:Readonly<{snapshotSha256:string;plan:StandaloneDraftVerificationPlan;planAttemptSha256?:string;commerceRequired?:true}>|null,env:Env=process.env):Promise<number>{
 if(!bound||bound.snapshotSha256!==input.snapshotSha256)return 0;
 const plan=runtimeVerificationPlan(bound.plan,bound.commerceRequired);
 const deny=()=>{throw Error("APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");};
 for(let recoveryGeneration=0;Number.isSafeInteger(recoveryGeneration);recoveryGeneration++){
  const attemptId=approvedStandaloneMigrationAttempt({...input,requested:true,resume:true,planAttemptSha256:bound.planAttemptSha256,recoveryGeneration},env);
  if(!attemptId)return deny();
  const row=await client.buildRun.findUnique({where:{id:`runtime:${attemptId}`}});
  // A canceled migration can advance only with the exact durable fence
  // receipt, and only before any runtime claim. Never treat it as success.
  if(!row){
   const migration=await client.buildRun.findUnique({where:{id:attemptId}});
   if(migration?.errorCode===RECONCILED_FENCED_MIGRATION){
    const m=migration.meta,secret=env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET;
    if(migration.status!=="canceled"||migration.operation!=="migrate"||migration.provider!=="zoebuild-verification-migration-v1"||migration.buildProjectId!==input.projectId||migration.sourceVersion!==input.sourceVersion||!migration.startedAt||!migration.completedAt||!Number.isFinite(migration.startedAt.getTime())||!Number.isFinite(migration.completedAt.getTime())||migration.startedAt>migration.completedAt||!m||typeof m!=="object"||Array.isArray(m)||typeof m.resourceId!=="string"||typeof secret!=="string")return deny();
    const resource=await client.buildResource.findUnique({where:{id:m.resourceId}});
    const binding=ordinaryMigrationRecoveryBinding({...input,attemptId},resource,m,secret),r=m.recovery;
    if(!binding||migration.startedAt.getTime()>binding.expiresAtMs||!r||typeof r!=="object"||Array.isArray(r)||Object.keys(r).sort().join(",")!=="checkpointSha256,executionId,historyState,operationId,proof"||r.operationId!==input.operationId||typeof r.checkpointSha256!=="string"||!SHA.test(r.checkpointSha256)||typeof r.executionId!=="string"||!ATTEMPT.test(r.executionId)||(r.historyState!=="absent"&&r.historyState!=="matching"&&r.historyState!=="other")||r.proof!==migrationRecoveryProof({attemptId,operationId:input.operationId,checkpointSha256:r.checkpointSha256,executionId:r.executionId,historyState:r.historyState,completedAtMs:migration.completedAt.getTime(),bindingFingerprint:binding.original.bindingFingerprint,history:binding.history},secret))return deny();
    continue;
   }
  }
  const reconciled=row?.status==="canceled"&&row.errorCode===RECONCILED_EXPIRED_RUNTIME;
  const fenced=row?.status==="canceled"&&row.errorCode===RECONCILED_FENCED_RUNTIME;
  const succeeded=row?.status==="succeeded";
  const relayClosed=row?.status==="canceled"&&row.errorCode===CLOSED_RUNTIME_RELAY_FAILURE;
  const rejected=row?.status==="failed";
  if(!row||(!reconciled&&!fenced&&!succeeded&&!relayClosed&&!rejected))return recoveryGeneration;
  // Ordinary functional rejection still belongs to the repair path. Only an
  // explicitly reconciled child can authorize a fresh attempt of the same draft.
  const childId=rejected?syntheticBrowserDebugAttemptId(attemptId):null;
  const child=childId?await client.buildRun.findUnique({where:{id:`debug:${childId}`}}):null;
  if(rejected&&!(child?.status==="canceled"&&child.errorCode===RECONCILED_SYNTHETIC_DEBUG))return recoveryGeneration;
  const m=row.meta;
  if(row.buildProjectId!==input.projectId||row.sourceVersion!==input.sourceVersion||row.operation!=="test"||row.provider!=="zoebuild-verification-runtime-v1"||!row.completedAt||!m||typeof m!=="object"||Array.isArray(m)||m.kind!==row.provider||m.ownerId!==input.ownerId||m.operationId!==input.operationId||m.snapshotSha256!==input.snapshotSha256||m.browserSha256!==plan.browserSha256||m.readbackSha256!==plan.readbackSha256||m.apiSha256!==plan.apiSha256||m.commerceRequired!==plan.commerceRequired||m.verificationMode!==plan.verificationMode||typeof m.bindingFingerprint!=="string"||!SHA.test(m.bindingFingerprint)||typeof m.checkpointSha256!=="string"||!SHA.test(m.checkpointSha256)||typeof m.resourceId!=="string"||(!rejected&&"rejection" in m)||((reconciled||fenced||relayClosed||rejected)&&"evidence" in m)||(!relayClosed&&"relayFailure" in m)||(!fenced&&"recoveryFence" in m))return deny();
  const resource=await client.buildResource.findUnique({where:{id:m.resourceId}}),c=resource?.config;
  if(!resource||resource.buildProjectId!==input.projectId||resource.provider!=="zoebuild-independent-postgres-v1"||resource.type!=="database"||resource.status!=="ready"||!c||typeof c!=="object"||Array.isArray(c)||c.ownerId!==input.ownerId||c.environment!=="verification"||c.attemptId!==attemptId||c.sourceVersion!==input.sourceVersion||c.snapshotSha256!==input.snapshotSha256||"syntheticBrowserDebug" in c||typeof c.expiresAtMs!=="number"||!Number.isSafeInteger(c.expiresAtMs)||c.expiresAtMs<=0)return deny();
  if(reconciled){if(c.expiresAtMs>row.completedAt.getTime())return deny();continue;}
  if(fenced){
   if(m.recoveryFence!==VERIFICATION_RECOVERY_FENCE||"readbackCount" in m||"existingDataVerification" in c||!row.startedAt||!Number.isFinite(row.startedAt.getTime())||!Number.isFinite(row.completedAt.getTime())||row.startedAt.getTime()>row.completedAt.getTime()||row.startedAt.getTime()>c.expiresAtMs||typeof m.executionId!=="string"||!ATTEMPT.test(m.executionId))return deny();
  }
  // Success is not a reconciliation marker: keep its evidence immutable, and
  // do not select a successor while the original allocation is still eligible.
  if(!row.startedAt||!Number.isFinite(row.startedAt.getTime())||!Number.isFinite(row.completedAt.getTime())||row.startedAt.getTime()>row.completedAt.getTime()||(!fenced&&row.completedAt.getTime()>c.expiresAtMs)||typeof m.executionId!=="string"||!ATTEMPT.test(m.executionId))return deny();
  if(rejected){
   const rejection=parseRuntimeBrowserRejection(m.rejection),d=child?.meta;
   if(!childId||!child||child.buildProjectId!==input.projectId||child.sourceVersion!==input.sourceVersion||child.provider!=="zoebuild-synthetic-browser-debug-v1"||child.operation!=="test"||!child.completedAt||row.errorCode!==null||!rejection||rejection.browserSha256!==plan.browserSha256||rejection.failedStep>=plan.browserSteps||!d||typeof d!=="object"||Array.isArray(d)||d.kind!==child.provider||d.ownerId!==input.ownerId||d.operationId!==input.operationId||d.snapshotSha256!==input.snapshotSha256||d.checkpointSha256!==m.checkpointSha256||d.parentAttemptId!==attemptId||d.executionId!==m.executionId||!isRecoverableSyntheticSelection(d,true))return deny();
   const runtime=await client.buildRun.findUnique({where:{id:`runtime:${childId}`}}),rm=runtime?.meta;
   if(!runtime||runtime.status!=="canceled"||runtime.errorCode!==RECONCILED_SYNTHETIC_DEBUG||runtime.provider!==row.provider||runtime.operation!=="test"||runtime.buildProjectId!==input.projectId||runtime.sourceVersion!==input.sourceVersion||!runtime.completedAt||runtime.completedAt.getTime()!==child.completedAt.getTime()||!rm||typeof rm!=="object"||Array.isArray(rm)||rm.kind!==row.provider||rm.ownerId!==input.ownerId||rm.operationId!==input.operationId||rm.snapshotSha256!==input.snapshotSha256||rm.checkpointSha256!==m.checkpointSha256||rm.executionId!==m.executionId||rm.browserSha256!==plan.browserSha256||rm.readbackSha256!==plan.readbackSha256||rm.apiSha256!==plan.apiSha256||typeof rm.resourceId!=="string"||"evidence" in rm||"rejection" in rm||"relayFailure" in rm)return deny();
   const sr=await client.buildResource.findUnique({where:{id:rm.resourceId}}),sc=sr?.config;
   if(!sr||sr.buildProjectId!==input.projectId||sr.type!=="database"||sr.provider!==resource.provider||sr.status!=="ready"||!sc||typeof sc!=="object"||Array.isArray(sc)||sc.ownerId!==input.ownerId||sc.environment!=="verification"||sc.attemptId!==childId||sc.sourceVersion!==input.sourceVersion||sc.snapshotSha256!==input.snapshotSha256||"existingDataVerification" in sc||typeof sc.expiresAtMs!=="number"||!Number.isSafeInteger(sc.expiresAtMs)||sc.expiresAtMs<=0||sc.expiresAtMs>child.completedAt.getTime()||c.expiresAtMs>child.completedAt.getTime())return deny();
   const sm=sc.syntheticBrowserDebug;
   if(!sm||typeof sm!=="object"||Array.isArray(sm)||sm.parentAttemptId!==attemptId||sm.executionId!==m.executionId||sm.checkpointSha256!==m.checkpointSha256||sm.operationId!==input.operationId)return deny();
   const cm=await client.buildRun.findUnique({where:{id:childId}}),cmMeta=cm?.meta;
   if(!cm||cm.provider!=="zoebuild-verification-migration-v1"||cm.operation!=="migrate"||cm.status!=="succeeded"||cm.errorCode!==null||cm.buildProjectId!==input.projectId||cm.sourceVersion!==input.sourceVersion||!cm.completedAt||!runtime.startedAt||cm.completedAt.getTime()>runtime.startedAt.getTime()||!cmMeta||typeof cmMeta!=="object"||Array.isArray(cmMeta)||cmMeta.kind!==cm.provider||cmMeta.ownerId!==input.ownerId||cmMeta.resourceId!==rm.resourceId||cmMeta.snapshotSha256!==input.snapshotSha256||typeof cmMeta.bindingFingerprint!=="string"||!SHA.test(cmMeta.bindingFingerprint)||verificationRuntimeBindingFingerprint(cmMeta.bindingFingerprint,plan,env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET!)!==rm.bindingFingerprint)return deny();
  }else if(relayClosed){
   const failure=parseRuntimeRelayFailure(m.relayFailure);
   if(!failure||failure.browserSha256!==plan.browserSha256||"readbackCount" in m)return deny();
  }else if(!fenced){
   const evidence=parseRuntimeEvidence(m.evidence);
   if(row.errorCode!==null||m.readbackCount!==plan.checks.length||!evidence||!runtimeEvidenceMatchesPlan(evidence,plan))return deny();
   if(c.expiresAtMs>Date.now())return recoveryGeneration;
  }
  // A successful terminal runtime follows a successful migration of this same
  // allocation. Never advance past an ambiguous or mismatched migration.
  const migration=await client.buildRun.findUnique({where:{id:attemptId}}),mm=migration?.meta;
  if(!migration||migration.status!=="succeeded"||migration.errorCode!==null||migration.operation!=="migrate"||migration.provider!=="zoebuild-verification-migration-v1"||migration.buildProjectId!==input.projectId||migration.sourceVersion!==input.sourceVersion||!migration.completedAt||!Number.isFinite(migration.completedAt.getTime())||migration.completedAt.getTime()>row.startedAt.getTime()||!mm||typeof mm!=="object"||Array.isArray(mm)||mm.kind!==migration.provider||mm.ownerId!==input.ownerId||mm.resourceId!==m.resourceId||mm.snapshotSha256!==input.snapshotSha256||typeof mm.bindingFingerprint!=="string"||!SHA.test(mm.bindingFingerprint)||verificationRuntimeBindingFingerprint(mm.bindingFingerprint,plan,env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET!)!==m.bindingFingerprint)return deny();
 }
 return deny();
}
