import "server-only";
import {isDeepStrictEqual} from "node:util";
import {deriveAppDatabaseNames,type PrismaClient} from "@zoeskoul/db";
import {verifyStandaloneDatabaseAdmission,type StandaloneDatabaseAdminConfiguration,type VerificationDatabaseScope} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {assertCopiedMigrationPreserved,parseExistingDataCopyPlan,type ExistingDataCopyPlan} from "../../../zoebuild/src/lib/build/standaloneExistingDataVerification";
import {admitVerificationMigration,claimVerificationMigration,completeVerificationMigration,verificationMigrationBindingFingerprint} from "../../../zoebuild/src/lib/build/standaloneVerificationMigrationJournal";

type Input=Readonly<{
 client:PrismaClient;
 scope:VerificationDatabaseScope;
 resourceId:string;
 admin:StandaloneDatabaseAdminConfiguration;
 plan:ExistingDataCopyPlan;
 publicationBindingSha256:string;
 authorize:()=>Promise<boolean>;
 env:Readonly<Record<string,string|undefined>>;
}>;
const denied=()=>Error("APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
function need(value:unknown):asserts value {if(!value)throw denied();}

/** A publication copies the complete saved migration ledger, not a pending
 * schema change. Claim the ordinary migration journal before observing it;
 * complete only via the canonical history and ACL verifier. No Runner grant,
 * migration CLI, candidate SQL, or synthetic success is involved. */
export async function verifyHostedPublicationCopiedMigration(input:Input):Promise<void>{
 const {client,scope,resourceId,admin,publicationBindingSha256,env}=input;
 const plan=parseExistingDataCopyPlan(input.plan);
 const secret=env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET;
 need(plan&&plan.baseline.length>0&&isDeepStrictEqual(plan.baseline,plan.target)&&
  scope.sourceVersion>0&&Number.isSafeInteger(scope.sourceVersion)&&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(scope.attemptId)&&
  /^[a-f0-9]{64}$/.test(scope.snapshotSha256)&&/^[a-f0-9]{64}$/.test(publicationBindingSha256)&&
  typeof secret==="string"&&secret.length>=32&&admin.fence.applicationSystemId!==admin.fence.platformSystemId);
 const read=async()=>{
  const rows=await client.buildResource.findMany({
   where:{buildProjectId:scope.projectId,type:"database",provider:"zoebuild-independent-postgres-v1",status:{not:"deleted"},config:{path:["attemptId"],equals:scope.attemptId}},
   select:{id:true,status:true,providerRef:true,secretRef:true,config:true},take:2
  });
  const row=rows[0],c=row?.config;
  need(rows.length===1&&row&&row.id===resourceId&&row.status==="ready"&&
   typeof row.providerRef==="string"&&/^[a-f0-9]{32}$/.test(row.providerRef)&&
   typeof row.secretRef==="string"&&row.secretRef.startsWith("zoebuild-secret:v1:")&&
   c&&typeof c==="object"&&!Array.isArray(c)&&c.schemaVersion===1&&c.environment==="verification"&&
   c.ownerId===scope.ownerId&&c.sourceVersion===scope.sourceVersion&&c.attemptId===scope.attemptId&&
   c.snapshotSha256===scope.snapshotSha256&&c.publicationOperationId===scope.attemptId&&
   !("syntheticBrowserDebug" in c)&&c.allocationId===row.providerRef&&
   c.clusterSystemId===admin.fence.applicationSystemId&&
   typeof c.expiresAtMs==="number"&&Number.isSafeInteger(c.expiresAtMs)&&c.expiresAtMs>Date.now()&&
   typeof c.migrationSecretRef==="string"&&c.migrationSecretRef.startsWith("zoebuild-secret:v1:")&&c.migrationSecretRef!==row.secretRef&&
   c.database===deriveAppDatabaseNames(scope.projectId,"verification",row.providerRef).database&&
   isDeepStrictEqual(parseExistingDataCopyPlan(c.existingDataVerification),plan));
  return {id:row.id,providerRef:row.providerRef,secretRef:row.secretRef,migrationSecretRef:c.migrationSecretRef,
   database:c.database as string,clusterSystemId:c.clusterSystemId as string,expiresAtMs:c.expiresAtMs};
 };
 try{
  need(await input.authorize());
  await verifyStandaloneDatabaseAdmission(client,admin);
  const binding=await read();
  const authorize=async()=>{
   try{return env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET===secret&&await input.authorize()&&
    isDeepStrictEqual(binding,await read())&&await input.authorize();}catch{return false;}
  };
  need(await authorize());
  const runScope={...scope,resourceId,bindingFingerprint:verificationMigrationBindingFingerprint(scope,binding,secret,plan,publicationBindingSha256)};
  // Single-use CAS prevents concurrent credential claims or replay on a
  // partially completed attempt. On failure the retained journal is fenced
  // and recovered by the existing expired-publication supervisor.
  await admitVerificationMigration(client,runScope,plan.target);
  need(await authorize());
  await claimVerificationMigration(client,runScope);
  need(await authorize());
  await assertCopiedMigrationPreserved({client,scope,resourceId,allocationId:binding.providerRef,admin,plan,env,authorize});
  need(await authorize());
  await completeVerificationMigration(client,runScope,admin,binding.database,binding.providerRef,authorize);
  need(await authorize());
  console.info("[ZOE-DB-MIGRATION-COMPLETION] "+JSON.stringify({projectId:scope.projectId,attemptId:scope.attemptId,stage:"publication-copy-history",outcome:"completed"}));
 }catch{throw denied();}
}
