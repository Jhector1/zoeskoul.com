import {mailStagingRuntimeConfigured} from "@zoeskoul/app-config/accounts";
import {localMailEnabled,stagingMailboxEnabled,mailWorkerEnabled} from "./runtimePolicy";
// CLI and web use one database attestation, not separate implementations.
export async function attestMailboxRuntime(tenantId:string) {
  if(localMailEnabled())return;
  if(!stagingMailboxEnabled() || tenantId!==process.env.ZOEMAIL_BUSINESS)throw Error("MAIL_DISABLED");
  await attestMailRuntime(tenantId);
}
export async function attestMailRuntime(tenantId:string) {
  if(localMailEnabled())return;
  if(!mailStagingRuntimeConfigured() || tenantId!==process.env.ZOEMAIL_BUSINESS)throw Error("MAIL_DISABLED");
  const {assertAccountsStagingDatabase}=await import("@zoeskoul/platform-server/auth/accountsStagingDatabaseRuntime");
  await assertAccountsStagingDatabase();
}
export async function attestMailWorker(tenantId:string) {
  if(!mailWorkerEnabled())throw Error("MAIL_DISABLED");
  await attestMailboxRuntime(tenantId);
}
