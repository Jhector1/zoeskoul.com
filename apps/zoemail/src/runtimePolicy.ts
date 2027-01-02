import {mailProductionFormsEnabled,mailWorkspaceGateway,mailAiGateway,mailStagingFormsEnabled,mailManualStudioEnabled} from "@zoeskoul/app-config/mail";
import {mailStagingRuntimeConfigured,mailProductionRuntimeConfigured} from "@zoeskoul/app-config/accounts";
type Env = Readonly<Record<string,string|undefined>>;
export function localMailEnabled(env:Env=process.env) {
  return ["test","development"].includes(env.NODE_ENV??"") && env.ZOEMAIL_LOCAL==="1";
}
export function stagingMailboxEnabled(env:Env=process.env) {
  return mailStagingRuntimeConfigured(env) && env.ZOEMAIL_STAGING_MAILBOX_ENABLED==="1";
}
// The inbox shell is admitted separately from live provider access. No default
// allowance for new actions. Each hosted capability requires its own admission.
const mailboxActions = new Set(["project.enroll","profile","oauth.begin","connect","sync","disconnect","history","read","seen","flag","move","download","submission.archive","draft","discard","signature"]);
const formsActions=new Set(["form.save","form.list","form.disable","inquiry.file"]);
const studioActions=new Set(["design.media","design.list","design.get","design.preview","design.save"]);
const marketingActions=new Set(["sender.add","sender.list","sender.check","audience.create","subscribers.import","subscribers.list",
  "subscribers.export","subscribers.unsubscribe","subscribers.block"]);
const campaignReadAndStopActions=new Set(["campaign.list","campaign.analytics","campaign.pause","campaign.cancel"]);
const campaignPreparationActions=new Set(["campaign.create","campaign.validate"]);
const campaignDispatchActions=new Set(["campaign.approve","campaign.schedule","campaign.resume","automation.schedule"]);
function campaignPreparationEnabled(env:Env) {
  return productionMarketingEnabled(env) && mailManualStudioEnabled(env) && env.ZOEMAIL_CAMPAIGNS_ENABLED==="1";
}
export function productionMailboxEnabled(env:Env=process.env) {
  return mailProductionRuntimeConfigured(env) && env.ZOEMAIL_RETENTION_ONLY!=="1" &&
    env.ZOEMAIL_MAILBOX_ENABLED==="1" && env.ZOEMAIL_CLAMD_SOCKET==="/run/zoemail/clamd.sock";
}
export function productionMarketingEnabled(env:Env=process.env) {
  return mailProductionRuntimeConfigured(env) && env.ZOEMAIL_RETENTION_ONLY!=="1" && env.ZOEMAIL_MARKETING_ENABLED==="1";
}
export function stagingFormActionEnabled(action:unknown,env:Env=process.env) {
  return typeof action==="string" && formsActions.has(action) && (mailStagingFormsEnabled(env) || mailProductionFormsEnabled(env));
}
export function stagingStudioActionEnabled(action:unknown,env:Env=process.env) {
  if(env.ZOEMAIL_RETENTION_ONLY==="1")return false;
  if(mailProductionRuntimeConfigured(env) && mailManualStudioEnabled(env)) {
    if(action==="design.ai" || action==="assistant.plan")return !!mailAiGateway(env);
    if(action==="design.test")return env.ZOEMAIL_TEST_SEND_ENABLED==="1" && productionDeliveryConfigured(env);
  }
  if(action==="design.reviewImage" || action==="design.publishImage") return mailManualStudioEnabled(env) && env.ZOEMAIL_PUBLICATION==="1";
  return typeof action==="string" && studioActions.has(action) && mailManualStudioEnabled(env);
}
export function mailActionEnabled(action:unknown,env:Env=process.env) {
  if(typeof action!=="string")return false;
  if(localMailEnabled(env))return true;
  if(mailProductionRuntimeConfigured(env)){
    if(env.ZOEMAIL_RETENTION_ONLY==="1")return false;
    // Enrollment binds an owned project to an existing workspace, not an IMAP
    // account. The workspace command still checks browser, entitlement and DB ownership.
    if(action==="project.enroll" && !!mailWorkspaceGateway(env))return true;
    if(action==="list" || stagingStudioActionEnabled(action,env) || stagingFormActionEnabled(action,env))return true;
    if(action==="administration")return productionMarketingEnabled(env);
    if(marketingActions.has(action))return productionMarketingEnabled(env);
    if(campaignReadAndStopActions.has(action))return productionMarketingEnabled(env);
    if(campaignPreparationActions.has(action))return campaignPreparationEnabled(env);
    if(campaignDispatchActions.has(action))return campaignPreparationEnabled(env) && productionDeliveryConfigured(env);
    return productionMailboxEnabled(env) && (mailboxActions.has(action) ||
      (action==="send" && env.ZOEMAIL_SEND_ENABLED==="1" && env.ZOEMAIL_SENT_ARCHIVE==="1"));
  }
  if(!mailStagingRuntimeConfigured(env))return false;
  if(action==="list")return true;
  if(stagingFormActionEnabled(action,env)||stagingStudioActionEnabled(action,env))return true;
  return stagingMailboxEnabled(env) && (mailboxActions.has(action) ||
    (action==="send" && env.ZOEMAIL_STAGING_SEND_ENABLED==="1"));
}
export function mailProviderEnabled(tenantId:string,env:Env=process.env) {
  return localMailEnabled(env) || ((productionMailboxEnabled(env) || stagingMailboxEnabled(env)) && tenantId===env.ZOEMAIL_BUSINESS);
}
export function productionReceiptsConfigured(env:Env=process.env) {
  return mailProductionRuntimeConfigured(env) && env.ZOEMAIL_RECEIPTS_ENABLED==="1" &&
    /^[0-9a-f]{64}$/.test(env.ZOEMAIL_UNSUBSCRIBE_SECRET??"") && env.ZOEMAIL_UNSUBSCRIBE_SECRET!==env.AUTH_SECRET &&
    !!env.ZOEMAIL_POSTAL_PUBLIC_KEY && !env.ZOEMAIL_HOOK_SECRET;
}
export function productionDeliveryConfigured(env:Env=process.env) {
  return productionReceiptsConfigured(env) && env.ZOEMAIL_RETENTION_ONLY!=="1" &&
    env.ZOEMAIL_DELIVERY_ENABLED==="1" && env.ZOEMAIL_DELIVERY_ARCHIVE==="1" && env.ZOEMAIL_R2_ARCHIVE==="1";
}
export function postalEndpoint(channel:string) {
  if(channel==="transactional")return "http://postal-transactional:5000";
  if(channel==="marketing")return "http://postal-marketing:5000";
  throw Error("MAIL_DISABLED");
}
// Each production lane receives just its own vault credential. No runtime
// discovery or operator-provided URL is needed. Legacy reviewed profiles
// continue through the same endpoint and channel checks below.
export function postalProfiles(env:Env=process.env) {
  if(env.ZOEMAIL_POSTAL_CHANNEL_KEY===undefined)return JSON.parse(env.ZOEMAIL_POSTAL??"{}");
  const lane=env.ZOEMAIL_LANE, business=env.ZOEMAIL_BUSINESS;
  if(!business || !lane || env.ZOEMAIL_POSTAL!==undefined || !productionDeliveryConfigured(env) ||
     env.ZOEMAIL_WORKER_ENABLED!=="1" || !(lane==="marketing" || lane==="transactional"))throw Error("MAIL_DISABLED");
  return {[business]:{[lane]:{url:postalEndpoint(lane),key:env.ZOEMAIL_POSTAL_CHANNEL_KEY,
    sender:lane==="transactional"?env.ZOEMAIL_POSTAL_SENDER:undefined}}};
}
// No automatic fallback from an unknown or unreviewed lane to mailbox sync.
export function productionWorkerLane(env:Env=process.env) {
  if(!mailProductionRuntimeConfigured(env) || env.ZOEMAIL_WORKER_ENABLED!=="1") return null;
  if(env.ZOEMAIL_RETENTION_ONLY==="1")return null;
  if(env.ZOEMAIL_LANE==="sync" && productionMailboxEnabled(env) && env.ZOEMAIL_SYNC_ENABLED==="1")return "sync";
  if(env.ZOEMAIL_LANE==="projection" && env.ZOEMAIL_PROJECTION_ENABLED==="1") return "projection";
  const lane=env.ZOEMAIL_LANE;
  if(lane==="dns" && env.ZOEMAIL_DNS_READ==="1")return "dns";
  if((lane==="marketing" || lane==="transactional") && productionDeliveryConfigured(env)) {
    try {
      const profiles=postalProfiles(env);
      const channels=profiles[env.ZOEMAIL_BUSINESS!];
      const profile=channels[lane];
      if(Object.keys(profiles).length===1 && Object.keys(channels).length===1 &&
         (lane!=="transactional" || (typeof profile.sender==="string" && /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(profile.sender))) &&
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
// Only the reviewed website ingress rewrites the public SDK path to this handler.
// Project and owner come from the release binding. submit rechecks both in PostgreSQL.
export function registeredSite(req:Request,env:Readonly<Record<string,string|undefined>>=process.env){
  if(!mailProductionFormsEnabled(env) || req.method!=="POST" ||
    req.headers.get("content-type")!=="application/json" || req.headers.get("sec-fetch-site")!=="same-origin" ||
    req.headers.get("x-forwarded-proto")!=="https" || req.headers.has("forwarded") ||
    ["cookie","authorization","x-zoemail-authority"].some(h=>req.headers.has(h)) || new URL(req.url).search)return null;
  const host=req.headers.get("host");
  if(!host || !/^[a-z0-9.-]{1,253}$/.test(host) || req.headers.get("origin")!=="https://"+host ||
     req.headers.get("x-forwarded-host")!==host)return null;
  try{
    const bindings=JSON.parse(env.ZOEMAIL_SITE_BINDINGS??"[]") as {host:string;projectId:string;owner:string}[];
    if(!Array.isArray(bindings) || bindings.length>512)return null;
    const rows=bindings.filter(x=>x.host===host);
    if(rows.length!==1 || ![rows[0].projectId,rows[0].owner].every(v=>typeof v==="string" && /^[a-zA-Z0-9_-]{1,128}$/.test(v)))return null;
    return rows[0];
  }catch{return null;}
}
