import {beforeEach,describe,expect,it,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
import type {StandaloneDatabaseAdminConfiguration} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
const h=vi.hoisted(()=>({admission:vi.fn(),admit:vi.fn(),claim:vi.fn(),preserve:vi.fn(),complete:vi.fn(),fingerprint:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/db",()=>({deriveAppDatabaseNames:()=>({database:"zb_"+"a".repeat(40)})}));
vi.mock("@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator",()=>({verifyStandaloneDatabaseAdmission:h.admission}));
vi.mock("./standaloneExistingDataVerification",()=>({parseExistingDataCopyPlan:(x:unknown)=>x,assertCopiedMigrationPreserved:h.preserve}));
vi.mock("./standaloneVerificationMigrationJournal",()=>({admitVerificationMigration:h.admit,claimVerificationMigration:h.claim,completeVerificationMigration:h.complete,verificationMigrationBindingFingerprint:h.fingerprint}));
import {verifyHostedPublicationCopiedMigration} from "./hostedPublicationCopiedMigration";
const scope={ownerId:"owner",projectId:"project-1",sourceVersion:1,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:"a".repeat(64)};
const history=[{name:"initial",checksum:"b".repeat(64)}],allocationId="c".repeat(32),database="zb_"+"a".repeat(40),resourceId="resource";
function fixture(){
 const plan={baseline:history,target:history};
 const row={id:resourceId,status:"ready",providerRef:allocationId,secretRef:"zoebuild-secret:v1:runtime",config:{schemaVersion:1,environment:"verification",ownerId:scope.ownerId,sourceVersion:1,attemptId:scope.attemptId,snapshotSha256:scope.snapshotSha256,publicationOperationId:scope.attemptId,allocationId,clusterSystemId:"123",database,migrationSecretRef:"zoebuild-secret:v1:migration",expiresAtMs:Date.now()+60_000,existingDataVerification:plan}};
 const findMany=vi.fn(async()=>[structuredClone(row)]);
 const authorize=vi.fn(async()=>true);
 const client={buildResource:{findMany}} as unknown as PrismaClient;
 const admin={fence:{applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"}} as StandaloneDatabaseAdminConfiguration;
 return {row,findMany,authorize,input:{client,scope,resourceId,admin,plan,publicationBindingSha256:"d".repeat(64),authorize,env:{ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET:"s".repeat(40)}}};
}
beforeEach(()=>{vi.resetAllMocks();h.fingerprint.mockReturnValue("e".repeat(64));});
describe("publication with copied and already-applied migration history",()=>{
 it("claims the canonical journal, checks recovery and data evidence, then completes against exact DB",async()=>{
  const f=fixture();
  await verifyHostedPublicationCopiedMigration(f.input);
  expect(h.admit).toHaveBeenCalledWith(f.input.client,expect.objectContaining({resourceId,bindingFingerprint:"e".repeat(64)}),history);
  expect(h.claim).toHaveBeenCalledOnce();
  expect(h.preserve).toHaveBeenCalledWith(expect.objectContaining({resourceId,allocationId,plan:f.input.plan}));
  expect(h.complete).toHaveBeenCalledWith(f.input.client,expect.objectContaining({attemptId:scope.attemptId}),f.input.admin,database,allocationId,expect.any(Function));
  expect(h.claim.mock.invocationCallOrder[0]).toBeLessThan(h.preserve.mock.invocationCallOrder[0]!);
  expect(h.preserve.mock.invocationCallOrder[0]).toBeLessThan(h.complete.mock.invocationCallOrder[0]!);
 });
 it("refuses pending migration SQL instead of marking it complete",async()=>{
  const f=fixture();
  await expect(verifyHostedPublicationCopiedMigration({...f.input,plan:{...f.input.plan,target:[...history,{name:"new",checksum:"f".repeat(64)}]}})).rejects.toThrow("APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
  expect(h.admit).not.toHaveBeenCalled();
 });
 it.each(["scope","expired","duplicate","database","owner","plan","operation","production"])("refuses %s binding before journal admission",async(mode)=>{
  const f=fixture();
  switch(mode){
   case "scope":f.row.config.snapshotSha256="f".repeat(64);break;
   case "expired":f.row.config.expiresAtMs=1;break;
   case "duplicate":f.findMany.mockResolvedValueOnce([f.row,f.row]);break;
   case "database":f.row.config.database="foreign";break;
   case "owner":f.row.config.ownerId="foreign";break;
   case "plan":f.row.config.existingDataVerification={baseline:[],target:history};break;
   case "operation":f.row.config.publicationOperationId="foreign";break;
   case "production":f.row.config.environment="production";break;
  }
  await expect(verifyHostedPublicationCopiedMigration(f.input)).rejects.toThrow("APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
  expect(h.admit).not.toHaveBeenCalled();
 });
 it("never completes after a failed claim or unverified copy",async()=>{
  const f=fixture();h.claim.mockRejectedValueOnce(Error("claim unavailable"));
  await expect(verifyHostedPublicationCopiedMigration(f.input)).rejects.toThrow("APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
  expect(h.preserve).not.toHaveBeenCalled();
  h.preserve.mockRejectedValueOnce(Error("copy evidence missing"));
  await expect(verifyHostedPublicationCopiedMigration(f.input)).rejects.toThrow("APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
  expect(h.complete).not.toHaveBeenCalled();
 });
 it("fences allocation drift before ACL completion",async()=>{
  const f=fixture();h.preserve.mockImplementationOnce(async()=>{f.row.config.ownerId="foreign";});
  await expect(verifyHostedPublicationCopiedMigration(f.input)).rejects.toThrow("APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
  expect(h.complete).not.toHaveBeenCalled();
 });
 it("does not report success when history or ACL completion fails",async()=>{
  const f=fixture();h.complete.mockRejectedValueOnce(Error("unverified ledger"));
  await expect(verifyHostedPublicationCopiedMigration(f.input)).rejects.toThrow("APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
  expect(h.complete).toHaveBeenCalledOnce();
 });
});
