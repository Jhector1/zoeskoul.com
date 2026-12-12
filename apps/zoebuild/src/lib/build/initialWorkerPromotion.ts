import "server-only";
import {isDeepStrictEqual} from "node:util";
import type {Prisma} from "@zoeskoul/db";
import {parseProjectSpecification} from "@zoeskoul/build-application";
import {createRegisteredWorkerVerificationJob} from "@zoeskoul/build-preparation";
import {requiresCandidateCommerceVerification,type BrowserFunctionalChecks} from "@zoeskoul/build-executor-contracts";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {candidateCommitPolicyDigest,candidateCommitRequestDigest,hasRetainableCandidateEvidence,ZOE_COMMIT_EVIDENCE_MAX_AGE_MS} from "./zoeVerifiedCandidateEvidence";
import type {TanstackCandidateBuildVerification} from "./zoeTanstackWorkerCandidate";
import type {ZoeAgentCommitScope} from "./zoeAgentCommitOutcome";
import {ZoeAgentCheckpointError} from "./zoeAgentCheckpointStore";
import {initialWorkspaceWhere,initialWorkspaceOperationId} from "./initialWorkspaceAuthority";
import {parseBuildWorkspaceMutation} from "./buildWorkspaceMutation";

type Specification=Parameters<typeof createRegisteredWorkerVerificationJob>[0]["specification"];
type Binding=Pick<ZoeAgentCommitScope,"ownerId"|"buildProjectId"|"operationId"|"executionId"|"baseVersion"|"editsSha256"|"checkpointContentSha256"|"nativeMediaApplied">;
export type InitialWorkerPromotionProof=Readonly<{kind:"initial-worker-promotion-v1"}>;
type Evidence=Readonly<{scope:Binding;specification:Specification;browserChecks?:BrowserFunctionalChecks;verification:TanstackCandidateBuildVerification;workspaceSha256:string}>;
const issued=new WeakMap<InitialWorkerPromotionProof,Evidence>();
const locked=new WeakMap<Prisma.TransactionClient,{proof:InitialWorkerPromotionProof;deadline:number}>();
function need(v:unknown):asserts v{if(!v)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");}
function exact(e:Evidence,workspace:WorkspaceStateV2){
 const {scope:s,specification,verification:v,browserChecks}=e;
 need(candidateCommitRequestDigest(workspace)===e.workspaceSha256&&hasRetainableCandidateEvidence(v)&&s.baseVersion===0&&v.sourceVersion===0);
 const request={...createRegisteredWorkerVerificationJob({workspace,specification,sourceVersion:0,buildProjectId:s.buildProjectId}),...(browserChecks?{browserChecks}:{})};
 // Database-bearing candidates require the independently journalled full-stack lane.
 const pkg=JSON.parse(request.files.find(f=>f.path==="package.json")?.content??"{}") as {dependencies?:Record<string,unknown>;devDependencies?:Record<string,unknown>};
 need(![pkg.dependencies,pkg.devDependencies].some(d=>d&&("prisma" in d||"@prisma/client" in d))&&!request.files.some(f=>f.path==="prisma.config.ts"||/^prisma\/.+\.prisma$/.test(f.path)||f.path.startsWith("prisma/migrations/")));
 const b=v.commitBinding,commerce=requiresCandidateCommerceVerification(request.files,specification.requirements.commerce);
 need(b.ownerId===s.ownerId&&b.projectId===s.buildProjectId&&b.policySha256===candidateCommitPolicyDigest(s.nativeMediaApplied,true)&&b.requestSha256===candidateCommitRequestDigest({request,specification})&&v.snapshotSha256===candidateCommitRequestDigest({files:request.files,binaryFiles:request.binaryFiles??[]})&&commerce===!!b.commerce&&(!b.commerce||b.commerce.productRequired===specification.requirements.commerce));
 const functional=v.runtimeSmoke?.state==="passed"?v.runtimeSmoke.functionalVerification:undefined;
 need(browserChecks?functional?.planSha256===candidateCommitRequestDigest(browserChecks)&&functional.stepsPassed===browserChecks.length:functional===undefined);
}
export function issueInitialWorkerPromotionProof(input:{scope:Binding;workspace:WorkspaceStateV2;specification:Specification;browserChecks?:BrowserFunctionalChecks;verification:TanstackCandidateBuildVerification}):InitialWorkerPromotionProof{
 const {workspace,...rest}=input;
 const evidence:Evidence=structuredClone({...rest,workspaceSha256:candidateCommitRequestDigest(parseBuildWorkspaceMutation(workspace))});
 need(evidence.scope.executionId&&evidence.scope.baseVersion===0);exact(evidence,parseBuildWorkspaceMutation(workspace));
 const proof:InitialWorkerPromotionProof=Object.freeze({kind:"initial-worker-promotion-v1"});issued.set(proof,evidence);return proof;
}
function read(commit:ZoeAgentCommitScope){
 const proof=commit.initialWorkerPromotion;need(proof);const e=issued.get(proof);need(e);
 need(Object.entries(e.scope).every(([k,v])=>commit[k as keyof Binding]===v)&&commit.baseVersion===0&&commit.executionId&&!commit.standalonePromotion);
 return {proof,e};
}
export function assertInitialWorkerPromotionWorkspace(commit:ZoeAgentCommitScope,workspace:WorkspaceStateV2){exact(read(commit).e,workspace);}
export async function lockInitialWorkerPromotionEvidence(tx:Prisma.TransactionClient,commit:ZoeAgentCommitScope){
 const {proof,e}=read(commit),s=e.scope,v=e.verification;need(hasRetainableCandidateEvidence(v));
 const initial=await tx.codeProject.findFirst({where:initialWorkspaceWhere(s),select:{creationRequestKey:true}});
 const operation=initialWorkspaceOperationId(initial?.creationRequestKey);need(operation&&s.operationId===`zb:edit:${s.buildProjectId}:${operation}`);
 const rows=await tx.$queryRaw<Array<{specification:unknown;nowMs:string}>>`SELECT b.specification,(EXTRACT(EPOCH FROM clock_timestamp())*1000)::bigint::text AS "nowMs" FROM "ZoeBuildAgentCheckpoint" d JOIN "BuildProject" b ON b.id=d."buildProjectId" WHERE b.id=${s.buildProjectId} AND d."userId"=${s.ownerId} AND d."operationId"=${s.operationId} AND d."sourceVersion"=0 AND d.phase='proposal-ready' AND d."contentSha256"=${s.checkpointContentSha256} AND d."commitOutcome" IS NULL FOR UPDATE OF d`;
 const row=rows[0],now=Number(row?.nowMs),age=now-v.commitBinding.verifiedAt,max=v.commitBinding.commerce?120_000:ZOE_COMMIT_EVIDENCE_MAX_AGE_MS;
 need(rows.length===1&&row&&isDeepStrictEqual(parseProjectSpecification(row.specification),e.specification)&&Number.isSafeInteger(now)&&age>=0&&age<max&&!locked.has(tx));
 locked.set(tx,{proof,deadline:performance.now()+max-age});
}
export function consumeInitialWorkerPromotionEvidence(tx:Prisma.TransactionClient,commit:ZoeAgentCommitScope){const {proof}=read(commit),binding=locked.get(tx);need(binding?.proof===proof&&performance.now()<binding.deadline);locked.delete(tx);issued.delete(proof);}
