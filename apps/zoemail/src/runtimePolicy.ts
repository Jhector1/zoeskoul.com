import {mailStagingFormsEnabled,mailStagingManualStudioEnabled} from "@zoeskoul/app-config/mail";
import {mailStagingRuntimeConfigured} from "@zoeskoul/app-config/accounts";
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
  return typeof action==="string" && studioActions.has(action) && mailStagingManualStudioEnabled(env);
}
export function mailActionEnabled(action:unknown,env:Env=process.env) {
  if(typeof action!=="string")return false;
  if(localMailEnabled(env))return true;
  if(!mailStagingRuntimeConfigured(env))return false;
  if(action==="list")return true;
  if(stagingFormActionEnabled(action,env)||stagingStudioActionEnabled(action,env))return true;
  return stagingMailboxEnabled(env) && (mailboxActions.has(action) ||
    (action==="send" && env.ZOEMAIL_STAGING_SEND_ENABLED==="1"));
}
export function mailProviderEnabled(tenantId:string,env:Env=process.env) {
  return localMailEnabled(env) || (stagingMailboxEnabled(env) && tenantId===env.ZOEMAIL_BUSINESS);
}
export function mailWorkerEnabled(env:Env=process.env) {
  return localMailEnabled(env) || (stagingMailboxEnabled(env) && env.ZOEMAIL_LANE==="sync" && env.ZOEMAIL_STAGING_SYNC_ENABLED==="1");
}
