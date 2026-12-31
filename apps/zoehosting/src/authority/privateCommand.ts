import {createHostingJournalClient,type PrismaClient} from "@zoeskoul/db";
import {configuredStandaloneDatabaseAdmin,verifyStandaloneDatabaseAdmission} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {commandHandler} from "./delegation";
import {productionHostedConfig} from "./hostedProductionPolicy";
import {advanceHostedManagement} from "../publication/hostedManagementCommand";
import {advanceHostedPublication} from "../publication/hostedPublicationCommand";

export async function privateCommands(authority:PrismaClient){
 const env=process.env;
 if(!productionHostedConfig(env)||env.ZOEBUILD_PUBLICATION_STORAGE_MODE!=="remote"||
    env.ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT!=="1"||!env.ZOEBUILD_SECRET_MASTER_KEY_B64||
    !/^[a-f0-9]{64}$/.test(env.ZOEHOSTING_DELEGATE_SECRET??"")||env.ZOEHOSTING_PROCESS)
  throw Error("HOSTING_AUTHORITY_CONFIGURATION");
 await verifyStandaloneDatabaseAdmission(authority,configuredStandaloneDatabaseAdmin());
 const worker=createHostingJournalClient();
 const handle=commandHandler(authority,worker,async id=>{
  if(id.startsWith("hosted-management:"))return advanceHostedManagement(worker);
  await advanceHostedPublication(worker);
  return true;
 });
 return {handle,close:()=>worker.$disconnect()};
}
