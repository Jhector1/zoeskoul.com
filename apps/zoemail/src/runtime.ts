import { createHash } from "node:crypto";
import {mailStagingRuntimeConfigured,mailProductionRuntimeConfigured} from "@zoeskoul/app-config/accounts";
import {productionMailboxEnabled,productionReceiptsConfigured,productionWorkerLane,localMailEnabled,stagingMailboxEnabled,mailWorkerEnabled} from "./runtimePolicy";
// Public selectors identify an isolated process. They confer no membership.
export function tenantSelector(tenantId:string){
  return createHash("sha256").update(tenantId).digest("hex").slice(0,32);
}
export function publicSelector(){
  if(localMailEnabled() || mailStagingRuntimeConfigured())return "";
  const tenant=process.env.ZOEMAIL_BUSINESS;
  if(!tenant || !mailProductionRuntimeConfigured())throw Error("MAIL_DISABLED");
  const selector=tenantSelector(tenant);
  if(process.env.ZOEMAIL_RUNTIME_LOGIN!=="zoe_mail_tenant_"+selector)throw Error("MAIL_DISABLED");
  return selector;
}
// CLI and web use one database attestation, not separate implementations.
export async function attestMailboxRuntime(tenantId:string) {
  if(localMailEnabled())return;
  if(!(productionMailboxEnabled() || stagingMailboxEnabled()) || tenantId!==process.env.ZOEMAIL_BUSINESS)throw Error("MAIL_DISABLED");
  await attestMailRuntime(tenantId);
}
export async function attestMailRuntime(tenantId:string) {
  if(localMailEnabled())return;
  if(!(mailProductionRuntimeConfigured() || mailStagingRuntimeConfigured()) || tenantId!==process.env.ZOEMAIL_BUSINESS)throw Error("MAIL_DISABLED");
  if(mailProductionRuntimeConfigured()){
    publicSelector();
  }
  const {assertAccountsStagingDatabase}=await import("@zoeskoul/platform-server/auth/accountsStagingDatabaseRuntime");
  await assertAccountsStagingDatabase();
}
export async function attestMailWorker(tenantId:string) {
  if(!mailWorkerEnabled())throw Error("MAIL_DISABLED");
  const lane=productionWorkerLane();
  if(lane==="marketing" || lane==="transactional") {
    await attestReceipts();
  }
  if(lane) return attestMailRuntime(tenantId);
  await attestMailboxRuntime(tenantId);
}

export async function attestLane(tenantId:string,lane:string) {
  if(localMailEnabled())return;
  if(productionWorkerLane()!==lane)throw Error("MAIL_DISABLED");
  await attestMailWorker(tenantId);
}

export async function attestReceipts(){
    if(!productionReceiptsConfigured())throw Error("MAIL_DISABLED");
    const {createPublicKey}=await import("node:crypto");
    const pem=process.env.ZOEMAIL_POSTAL_PUBLIC_KEY??"";
    if(!pem.startsWith("-----BEGIN PUBLIC KEY-----"))throw Error("MAIL_DISABLED");
    const key=createPublicKey(pem);
    if(key.asymmetricKeyType!=="rsa" || (key.asymmetricKeyDetails?.modulusLength??0)<2048)throw Error("MAIL_DISABLED");
}
