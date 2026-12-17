import "server-only";
import {createHmac} from "node:crypto";
import {databaseSchemaBinding} from "./zoeDatabaseSchemaTool";
import {databaseBrowserConfiguration} from "./projectDatabaseBrowserConfiguration";
import {assertIndependentRuntimePrivileges,createStandalonePostgresAdminConnect,deriveAppDatabaseNames} from "@zoeskoul/db";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {configuredStandaloneDatabaseAdmin,createStandaloneDatabaseCredentialResolver,verifyStandaloneDatabaseAdmission,type DatabaseScope} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {configuredStandaloneDatabaseTransport} from "./standaloneDatabaseTransport";
import {hasBlockingDevelopmentMigration} from "./standaloneDevelopmentMigrationJournal";
import {parseDatabaseBrowserScope,isDatabaseMutation,type DatabaseBrowseResult,type DatabaseRecordMutationResult,type DatabaseBrowserResult} from "./projectDatabaseBrowserContract";
import {browseProjectDatabase,mutateProjectDatabaseRecord} from "./projectDatabaseBrowserQuery";
const need=(ok:unknown)=>{if(!ok)throw Error("DATABASE_BROWSER_UNAVAILABLE");};
/** Private service only. Development browsing never promotes a runtime fence,
 * provisions a resource or opens a migration credential. The dedicated edit
 * operation below may insert, update or delete exactly one development record. */
export async function readProjectDatabaseBrowser(input:unknown):Promise<DatabaseBrowseResult>{
 const result=await withProjectDatabaseBrowser(input,false);if(result.kind!=="tables"&&result.kind!=="rows")throw Error("DATABASE_BROWSER_INVALID");return result;
}
export async function editProjectDatabaseBrowser(input:unknown):Promise<DatabaseRecordMutationResult>{
 const result=await withProjectDatabaseBrowser(input,true);if(result.kind==="tables"||result.kind==="rows")throw Error("DATABASE_BROWSER_INVALID");return result;
}
async function withProjectDatabaseBrowser(input:unknown,write:boolean):Promise<DatabaseBrowserResult>{
 const bound=parseDatabaseBrowserScope(input);if(!bound||write!==isDatabaseMutation(bound.request))throw Error("DATABASE_BROWSER_INVALID");
 if(bound.environment==="production"){
  const {readCommittedProductionDatabaseBrowser,editCommittedProductionDatabaseBrowser}=await import("./projectProductionDatabaseBrowserAuthority");
  const {environment:_,...production}=bound;
  return write?editCommittedProductionDatabaseBrowser(production):readCommittedProductionDatabaseBrowser(production);
 }
 const {ownerId,projectId,request}=bound;
 const admin=configuredStandaloneDatabaseAdmin();const transport=configuredStandaloneDatabaseTransport(process.env);
 if(!transport)throw Error("DATABASE_BROWSER_UNAVAILABLE");
 const load=()=>prisma.buildProject.findFirst({where:{id:projectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId,visibility:"private",scopeKind:"personal",archivedAt:null}},select:{codeProject:{select:{currentVersion:true}},resources:{where:{type:"database",provider:"zoebuild-independent-postgres-v1",config:{path:["environment"],equals:"development"}},select:{id:true,status:true,providerRef:true}}}});
 const p=await load(),r=p?.resources[0];
 if(!p||!r||p.resources.length!==1||r.status!=="ready"||typeof r.providerRef!=="string"||! /^[a-f0-9]{32}$/.test(r.providerRef)||p.codeProject.currentVersion<1)throw Error("DATABASE_BROWSER_UNAVAILABLE");
 const resourceId=r.id,allocationId=r.providerRef,sourceVersion=p.codeProject.currentVersion;
 const binding=bound.schemaBinding??bound.recordCommandBinding??bound.recordQueryBinding;
 if(binding!==undefined)need(binding===databaseSchemaBinding(ownerId,projectId,sourceVersion,resourceId,allocationId));
 const scope:DatabaseScope={ownerId,projectId,sourceVersion};
 const authorize=async(candidate:DatabaseScope,purpose:"runtime"|"migration")=>{
  if(purpose!=="runtime"||candidate.ownerId!==ownerId||candidate.projectId!==projectId||candidate.sourceVersion!==sourceVersion||"environment" in candidate||"attemptId" in candidate)return false;
  const now=await load();return !!now&&now.codeProject.currentVersion===sourceVersion&&now.resources.length===1&&now.resources[0]?.id===resourceId&&now.resources[0]?.providerRef===allocationId&&now.resources[0]?.status==="ready"&&!await hasBlockingDevelopmentMigration(prisma,projectId,sourceVersion);
 };
 await verifyStandaloneDatabaseAdmission(prisma,admin);
 need(await authorize(scope,"runtime"));
 await assertIndependentRuntimePrivileges(admin.connect,admin.fence,{projectId,environment:"development",allocationId});
 const names=deriveAppDatabaseNames(projectId,"development",allocationId);
 return createStandaloneDatabaseCredentialResolver(prisma).withRuntimeCredential({scope,fence:admin.fence,resourceId,authorize},async credential=>{
  need(credential.purpose==="runtime"&&credential.database===names.database&&credential.username===names.runtimeRole&&credential.allocationId===allocationId&&credential.clusterSystemId===admin.fence.applicationSystemId);
  // Fresh TLS connection as the existing restricted runtime login. The admin
  // adapter is a generic verified pg transport; no admin login is used here.
  const connect=createStandalonePostgresAdminConnect({...transport,username:credential.username,password:credential.password});
  const secret=databaseBrowserConfiguration()?.secret;
  need(secret&&/^[a-f0-9]{64}$/.test(secret));
  // A row reference is valid only for the exact owner, project, allocation,
  // cluster and saved revision from which it was read. No credential in it.
  const key=createHmac("sha256",Buffer.from(secret!,"hex")).update(JSON.stringify(["zoebuild-db-edit-v1",ownerId,projectId,resourceId,allocationId,sourceVersion,admin.fence.applicationSystemId])).digest();
  const editing={key,authorize:()=>authorize(scope,"runtime")};
  if(isDatabaseMutation(request)){
   const result=await connect(names.database,session=>mutateProjectDatabaseRecord(session,names,request,editing));
   if(result.kind==="update"?result.updated:result.changed)console.info(JSON.stringify({event:"zoebuild-development-record-mutation",action:request.action,projectId,ownerId,sourceVersion}));
   return result;
  }
  const result=await connect(names.database,session=>browseProjectDatabase(session,names,request,bound.recordQueryBinding===undefined?editing:undefined));
  need(await authorize(scope,"runtime"));return result;
 });
}
