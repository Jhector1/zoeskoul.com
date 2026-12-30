import {mailStagingFormsEnabled,mailManualStudioEnabled} from "@zoeskoul/app-config/mail";
import {mailStagingRuntimeConfigured,mailProductionRuntimeConfigured} from "@zoeskoul/app-config/accounts";
type Env = Readonly<Record<string,string|undefined>>;
export function localMailEnabled(env:Env=process.env) {
  return ["test","development"].includes(env.NODE_ENV??"") && env.ZOEMAIL_LOCAL==="1";
}
export function stagingMailboxEnabled(env:Env=process.env) {
  return mailStagingRuntimeConfigured(env) && env.ZOEMAIL_STAGING_MAILBOX_ENABLED==="1";
}
// The inbox shell is admitted separately from live provider access. No default
// allowance for new actions; forms, campaigns, AI, Postal and remote images stay closed.
const mailboxActions = new Set(["project.enroll","profile","connect","sync","disconnect","history","read","seen","flag","move","download","submission.archive","draft","discard","signature"]);
const formsActions=new Set(["form.save","form.list","form.disable","inquiry.file"]);
const studioActions=new Set(["design.media","design.list","design.get","design.preview","design.save"]);
export function stagingFormActionEnabled(action:unknown,env:Env=process.env) {
  return typeof action==="string" && formsActions.has(action) && mailStagingFormsEnabled(env);
}
export function stagingStudioActionEnabled(action:unknown,env:Env=process.env) {
  if(action==="design.reviewImage" || action==="design.publishImage") return mailManualStudioEnabled(env) && env.ZOEMAIL_PUBLICATION==="1";
  return typeof action==="string" && studioActions.has(action) && mailManualStudioEnabled(env);
}
export function mailActionEnabled(action:unknown,env:Env=process.env) {
  if(typeof action!=="string")return false;
  if(localMailEnabled(env))return true;
  if(mailProductionRuntimeConfigured(env))return action==="list" || stagingStudioActionEnabled(action,env);
  if(!mailStagingRuntimeConfigured(env))return false;
  if(action==="list")return true;
  if(stagingFormActionEnabled(action,env)||stagingStudioActionEnabled(action,env))return true;
  return stagingMailboxEnabled(env) && (mailboxActions.has(action) ||
    (action==="send" && env.ZOEMAIL_STAGING_SEND_ENABLED==="1"));
}
export function mailProviderEnabled(tenantId:string,env:Env=process.env) {
  return localMailEnabled(env) || (stagingMailboxEnabled(env) && tenantId===env.ZOEMAIL_BUSINESS);
}
export function productionDeliveryConfigured(env:Env=process.env) {
  return mailProductionRuntimeConfigured(env) && env.ZOEMAIL_DELIVERY_ENABLED==="1" &&
    env.ZOEMAIL_DELIVERY_ARCHIVE==="1" && env.ZOEMAIL_R2_ARCHIVE==="1" &&
    /^[0-9a-f]{64}$/.test(env.ZOEMAIL_UNSUBSCRIBE_SECRET??"") &&
    env.ZOEMAIL_UNSUBSCRIBE_SECRET!==env.AUTH_SECRET && !!env.ZOEMAIL_POSTAL_PUBLIC_KEY &&
    !env.ZOEMAIL_HOOK_SECRET;
}
export function postalEndpoint(channel:string) {
  if(channel==="transactional")return "http://postal-transactional:5000";
  if(channel==="marketing")return "http://postal-marketing:5000";
  throw Error("MAIL_DISABLED");
}
// No automatic fallback from an unknown or unreviewed lane to mailbox sync.
export function productionWorkerLane(env:Env=process.env) {
  if(!mailProductionRuntimeConfigured(env) || env.ZOEMAIL_WORKER_ENABLED!=="1") return null;
  if(env.ZOEMAIL_LANE==="projection" && env.ZOEMAIL_PROJECTION_ENABLED==="1") return "projection";
  const lane=env.ZOEMAIL_LANE;
  if(lane==="dns" && env.ZOEMAIL_DNS_READ==="1")return "dns";
  if((lane==="marketing" || lane==="transactional") && productionDeliveryConfigured(env)) {
    try {
      const profiles=JSON.parse(env.ZOEMAIL_POSTAL??"{}");
      const channels=profiles[env.ZOEMAIL_BUSINESS!];
      const profile=channels[lane];
      if(Object.keys(profiles).length===1 && Object.keys(channels).length===1 &&
         profile.url===postalEndpoint(lane) && typeof profile.key==="string" &&
         /^[a-zA-Z0-9_-]{24,128}$/.test(profile.key) &&
         ![env.AUTH_SECRET,env.ZOEMAIL_UNSUBSCRIBE_SECRET].includes(profile.key))return lane;
    } catch {return null;}
  }
  if(env.ZOEMAIL_LANE==="inventory") return "inventory";
  if(env.ZOEMAIL_LANE==="archive" && env.ZOEMAIL_R2_ARCHIVE==="1") return "archive";
  return null;
}
export function mailWorkerEnabled(env:Env=process.env) {
  return localMailEnabled(env) || !!productionWorkerLane(env) || (stagingMailboxEnabled(env) && env.ZOEMAIL_LANE==="sync" && env.ZOEMAIL_STAGING_SYNC_ENABLED==="1");
}
