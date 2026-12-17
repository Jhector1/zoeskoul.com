import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {configuredStandaloneDatabaseAdmin,readOwnedProductionDatabaseBinding,verifyStandaloneDatabaseAdmission} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {databaseBrowserConfiguration} from "./projectDatabaseBrowserConfiguration";
import {productionAllocationRecoveryBinding,recoverPendingProductionRecordMutation} from "./projectProductionRecordInsertJournal";
import {observeDetachedProductionTransaction,readProductionRecoveryCheckpoint} from "./projectProductionTransactionProof";

/** Private authority only. A failed ordinary production table browse can
 * reconcile a pending receipt after unpublish, not read unpublished data.
 * No runtime credential, publication grant, provider action or DML is used. */
export async function recoverDetachedProductionRecordMutation(ownerId:string,projectId:string):Promise<boolean>{
 try{
  const secret=databaseBrowserConfiguration()?.secret;
  if(!secret||! /^[a-f0-9]{64}$/.test(secret))return false;
  const admin=configuredStandaloneDatabaseAdmin();
  const observe=async()=>{
   const project=await prisma.buildProject.findFirst({where:{id:projectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId,visibility:"private",scopeKind:"personal",archivedAt:null}},select:{codeProject:{select:{currentVersion:true}},resources:{where:{type:"database",provider:"zoebuild-independent-postgres-v1",config:{path:["environment"],equals:"production"}},select:{id:true,status:true,providerRef:true}}}});
   const r=project?.resources[0],sourceVersion=project?.codeProject.currentVersion;
   if(!project||project.resources.length!==1||!r||r.status!=="ready"||typeof r.providerRef!=="string"||! /^[a-f0-9]{32}$/.test(r.providerRef)||typeof sourceVersion!=="number"||sourceVersion<1)return null;
   const allocation=await readOwnedProductionDatabaseBinding(prisma,{ownerId,projectId,sourceVersion,environment:"production"},admin.fence,r.id);
   if(allocation.allocationId!==r.providerRef||allocation.resourceId!==r.id||allocation.clusterSystemId!==admin.fence.applicationSystemId)return null;
   // Recheck private personal ownership after the canonical locked journal read.
   const owned=await prisma.buildProject.findFirst({where:{id:projectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId,visibility:"private",scopeKind:"personal",archivedAt:null,currentVersion:sourceVersion}},select:{id:true}});
   return owned?{ownerId,projectId,...allocation}:null;
  };
  const allocation=await observe();if(!allocation)return false;
  const binding=productionAllocationRecoveryBinding(secret,allocation);
  const authorize=async()=>{const current=await observe();return Boolean(current&&productionAllocationRecoveryBinding(secret,current)===binding);};
  return await recoverPendingProductionRecordMutation(prisma,{projectId,ownerId,binding,authorize,observe:async(proof,checkpoint)=>{
   await verifyStandaloneDatabaseAdmission(prisma,admin);
   if(!await authorize())return null;
   const outcome=await admin.connect(allocation.database,session=>observeDetachedProductionTransaction(session,allocation,proof,checkpoint));
   return outcome&&await admin.connect(admin.fence.maintenanceDatabase,session=>readProductionRecoveryCheckpoint(session,allocation.clusterSystemId))===checkpoint?outcome:null;
  }});
 }catch{return false;}
}
