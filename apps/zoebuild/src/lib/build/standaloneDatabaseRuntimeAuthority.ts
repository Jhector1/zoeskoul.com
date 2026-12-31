import {platformPostgres} from "@zoeskoul/app-config/postgres-policy";
import {resolveAuthorityPlatformIdentity} from "../../../scripts/zoebuild-worker-platform-identity.cjs";
import "server-only";
import {configuredStandaloneDatabaseTransport} from "./standaloneDatabaseTransport";
import { createHmac, timingSafeEqual } from "node:crypto";
import { deriveAppDatabaseNames, assertIndependentRuntimePrivileges, observeDevelopmentRuntimeFence } from "@zoeskoul/db";
import { createRegisteredDetachedProductionBuildJob } from "@zoeskoul/build-preparation";
import { createPrismaBuildProjectReader } from "./readBuildProjects";
import { expectedStandaloneDevelopmentHistory } from "./standaloneDevelopmentSchemaAdmission";
import { hasBlockingDevelopmentMigration, reopenPromotedDevelopmentRuntime } from "./standaloneDevelopmentMigrationJournal";
import { observeStandaloneMigrationHistory } from "./standaloneVerificationMigrationJournal";
import { prisma } from "@zoeskoul/platform-server/prisma";
import { configuredStandaloneDatabaseAdmin, createStandaloneDatabaseCredentialResolver, verifyStandaloneDatabaseAdmission, type DatabaseScope } from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import { requireRunnerActorKey } from "@/lib/server/runnerActorKey";

/** Development runtime authority for the exact owned saved revision. This is
 * not a general database credential API, provisioning API or migration grant. */
const PROVIDER = "zoebuild-independent-postgres-v1";
const ID = /^[A-Za-z0-9_-]{4,128}$/;
const ACTOR = /^u:[a-f0-9]{64}$/;
const TAG = /^[a-f0-9]{64}$/;
export class StandaloneDatabaseRuntimeAuthorityUnavailable extends Error {
  constructor(){super("Database runtime authority temporarily unavailable.");}
}
type RuntimeRequest = Readonly<{action:"resolve";actorKey:string;projectId:string;sourceVersion:number} | {action:"authorize";actorKey:string;projectId:string;sourceVersion:number;bindingFingerprint:string} | {action:"rebind";actorKey:string;projectId:string;sourceVersion:number;previousSourceVersion:number;previousBindingFingerprint:string}>;
function equal(a:string,b:string) { const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y); }
export function parseStandaloneDatabaseRuntimeRequest(value:unknown):RuntimeRequest|null {
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const v=value as Record<string,unknown>;
  if(typeof v.actorKey!=="string"||!ACTOR.test(v.actorKey)||typeof v.projectId!=="string"||!ID.test(v.projectId)||typeof v.sourceVersion!=="number"||!Number.isSafeInteger(v.sourceVersion)||v.sourceVersion<1)return null;
  const scope={actorKey:v.actorKey,projectId:v.projectId,sourceVersion:v.sourceVersion};
  if(v.action==="resolve"&&Object.keys(v).length===4)return {...scope,action:"resolve"};
  if(v.action==="authorize"&&Object.keys(v).length===5&&typeof v.bindingFingerprint==="string"&&TAG.test(v.bindingFingerprint))return {...scope,action:"authorize",bindingFingerprint:v.bindingFingerprint};
  if(v.action==="rebind"&&Object.keys(v).length===6&&typeof v.previousSourceVersion==="number"&&Number.isSafeInteger(v.previousSourceVersion)&&v.previousSourceVersion>0&&v.previousSourceVersion<v.sourceVersion&&typeof v.previousBindingFingerprint==="string"&&TAG.test(v.previousBindingFingerprint))return {...scope,action:"rebind",previousSourceVersion:v.previousSourceVersion,previousBindingFingerprint:v.previousBindingFingerprint};
  return null;
}
export function standaloneDatabaseRuntimeConfigured(projectId:string,env:Readonly<Record<string,string|undefined>>) {
  return (env.NODE_ENV==="development"||env.NODE_ENV==="production")&&!!resolveAuthorityPlatformIdentity(env)&&ID.test(projectId)&&typeof env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET==="string"&&env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET.length>=32;
}
/** No credentials on authorization polls. Include the allocation and vault
 * reference in the fingerprint so a replaced/revoked binding cannot survive. */
function bindingFingerprint(scope:DatabaseScope,resource:Readonly<{id:string;providerRef:string;secretRef:string;migrationSecretRef:string;database:string;clusterSystemId:string}>,secret:string) {
  return createHmac("sha256",secret).update(JSON.stringify(["zoebuild-db-preview-binding-v1",scope.ownerId,scope.projectId,scope.sourceVersion,resource.id,resource.providerRef,resource.secretRef,resource.migrationSecretRef,resource.database,resource.clusterSystemId])).digest("hex");
}
export async function resolveStandaloneDatabaseRuntimeAuthority(value:unknown, env:Readonly<Record<string,string|undefined>>=process.env) {
  const input=parseStandaloneDatabaseRuntimeRequest(value);
  if(!input||!standaloneDatabaseRuntimeConfigured(input.projectId,env))return null;
  try {
    const admin=configuredStandaloneDatabaseAdmin(env);
    const secret=env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET!;
    // The current revision, project and actual owner are always DB-derived.
    const readBinding=async(superseded=false)=>{
      if(!standaloneDatabaseRuntimeConfigured(input.projectId,env))return null;
      const platformIdentity=resolveAuthorityPlatformIdentity(env);
      if(!platformIdentity)return null;
      const [identity]=await prisma.$queryRaw<Array<{ok:boolean}>>`SELECT current_database()=${platformIdentity.database} AND current_schema()='public' AND inet_server_port()=${platformIdentity.port} AND (${platformIdentity.role}::text IS NULL OR (current_user::text=${platformIdentity.role}::text AND current_setting('server_version_num')::int/10000=${platformPostgres.major}::int)) AND NOT pg_is_in_recovery() AND (SELECT system_identifier::text=${admin.fence.platformSystemId} FROM pg_control_system()) AND EXISTS(SELECT 1 FROM "_prisma_migrations" WHERE migration_name='20261204200000_zoebuild_independent_database_journal' AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS ok`;
      if(identity?.ok!==true)return null;
      const project=await prisma.buildProject.findFirst({where:{id:input.projectId,stackId:"tanstack-start-v1",status:"draft",codeProject:{visibility:"private",scopeKind:"personal",archivedAt:null,currentVersion:superseded?{gt:input.sourceVersion}:input.sourceVersion}},select:{codeProject:{select:{ownerId:true,currentVersion:true}},resources:{where:{type:"database",provider:PROVIDER,config:{path:["environment"],equals:"development"}},select:{id:true,status:true,providerRef:true,secretRef:true,config:true}}}});
      if(!project||!equal(input.actorKey,await requireRunnerActorKey(project.codeProject.ownerId))||project.resources.length!==1)return null;
      // A newer head may retain the old listener ONLY in suspended state.
      // Never grant access to a stale revision, even when the allocation matches.
      if(superseded&&(!Number.isSafeInteger(project.codeProject.currentVersion)||project.codeProject.currentVersion<=input.sourceVersion))return null;
      if(await hasBlockingDevelopmentMigration(prisma,input.projectId,input.action==="rebind"?input.previousSourceVersion:input.sourceVersion))return null;
      const row=project.resources[0]!;const config=row.config;
      if(row.status!=="ready"||typeof row.providerRef!=="string"||!/^[a-f0-9]{32}$/.test(row.providerRef)||typeof row.secretRef!=="string"||!row.secretRef.startsWith("zoebuild-secret:v1:")||!config||typeof config!=="object"||Array.isArray(config)||config.schemaVersion!==1||config.environment!=="development"||config.ownerId!==project.codeProject.ownerId||config.clusterSystemId!==admin.fence.applicationSystemId||config.allocationId!==row.providerRef)return null;
      const scope:DatabaseScope={ownerId:project.codeProject.ownerId,projectId:input.projectId,sourceVersion:input.sourceVersion};
      const names=deriveAppDatabaseNames(scope.projectId,"development",row.providerRef);
      if(config.database!==names.database||typeof config.migrationSecretRef!=="string"||!config.migrationSecretRef.startsWith("zoebuild-secret:v1:")||config.migrationSecretRef===row.secretRef)return null;
      const resource={id:row.id,providerRef:row.providerRef,secretRef:row.secretRef,migrationSecretRef:config.migrationSecretRef,database:names.database,clusterSystemId:admin.fence.applicationSystemId};
      const fingerprintFor=(sourceVersion:number)=>bindingFingerprint({...scope,sourceVersion},resource,secret);
      return {scope,resourceId:row.id,allocationId:row.providerRef,database:names.database,fingerprint:fingerprintFor(input.sourceVersion),fingerprintFor};
    };
    const initial=await readBinding();
    if(!initial){
      if(input.action==="authorize"){
        const newer=await readBinding(true);
        if(newer&&equal(input.bindingFingerprint,newer.fingerprint))throw new StandaloneDatabaseRuntimeAuthorityUnavailable();
      }
      return null;
    }
    if(input.action==="authorize")return equal(input.bindingFingerprint,initial.fingerprint)?{ok:true as const}:null;
    if(input.action==="rebind"&&!equal(input.previousBindingFingerprint,initial.fingerprintFor(input.previousSourceVersion)))return null;
    const transport=configuredStandaloneDatabaseTransport(env);
    if(!transport)return null;
    const {port,caPem}=transport;
    await verifyStandaloneDatabaseAdmission(prisma,admin);
    const authorize=async(scope:DatabaseScope,purpose:"runtime"|"migration")=>{
      if(purpose!=="runtime"||scope.ownerId!==initial.scope.ownerId||scope.projectId!==initial.scope.projectId||scope.sourceVersion!==initial.scope.sourceVersion)return false;
      const current=await readBinding();return !!current&&equal(current.fingerprint,initial.fingerprint);
    };
    // Reuse the canonical managed-source reader and signed build request.
    // Do not read a stripped legacy workspace or trust a Runner-supplied history.
    const saved=await createPrismaBuildProjectReader(prisma).getOwnedBuildProject(initial.scope.ownerId,initial.scope.projectId);
    if(!saved||saved.buildProjectId!==initial.scope.projectId||saved.sourceVersion!==initial.scope.sourceVersion||saved.status!=="draft"||saved.stackId!=="tanstack-start-v1"||saved.specification?.stackId!=="tanstack-start-v1")return null;
    const {request}=createRegisteredDetachedProductionBuildJob({buildProjectId:saved.buildProjectId,sourceVersion:saved.sourceVersion,specification:saved.specification,workspace:saved.workspace});
    const history=expectedStandaloneDevelopmentHistory(request.files);
    if(!await authorize(initial.scope,"runtime"))return null;
    const fenceState=await observeDevelopmentRuntimeFence(admin.connect,admin.fence,{projectId:initial.scope.projectId,allocationId:initial.allocationId});
    if(fenceState.state==="suspended"){
      if(input.action==="rebind")return null; // Rebinding is never migration promotion.
      await reopenPromotedDevelopmentRuntime(prisma,{scope:initial.scope,resourceId:initial.resourceId,allocationId:initial.allocationId,admin,history,binding:fenceState.binding,authorize:()=>authorize(initial.scope,"runtime")});
    }
    await observeStandaloneMigrationHistory({scope:initial.scope,environment:"development",admin,database:initial.database,allocationId:initial.allocationId,history});
    await assertIndependentRuntimePrivileges(admin.connect,admin.fence,{projectId:initial.scope.projectId,environment:"development",allocationId:initial.allocationId});
    if(!await authorize(initial.scope,"runtime"))return null;
    const resolver=createStandaloneDatabaseCredentialResolver(prisma);
    return await resolver.withRuntimeCredential({scope:initial.scope,fence:admin.fence,resourceId:initial.resourceId,authorize},async credential=>{
      if(credential.purpose!=="runtime"||credential.allocationId!==initial.allocationId||credential.database!==initial.database||!await authorize(initial.scope,"runtime"))throw Error("APP_DATABASE_RUNTIME_AUTHORITY_DENIED");
      // Private service reply only: no administrator/migration secret, vault
      // reference, application source or account identifier is returned.
      return {ok:true as const,bindingFingerprint:initial.fingerprint,database:credential.database,username:credential.username,password:credential.password,port,caPem};
    });
  }catch{
    // An unavailable database or control-plane check is distinct from an
    // authoritative rejection. Neither result grants access.
    if(input.action==="authorize")throw new StandaloneDatabaseRuntimeAuthorityUnavailable();
    return null;
  }
}
