import {accountsProductionMailEnabled,mailProductionRuntimeConfigured,accountsStagingMailEnabled,mailStagingRuntimeConfigured} from "./accounts";
type Env=Readonly<Record<string,string|undefined>>;
export const mailApplicationServicePath="/api/application";
// Only trusted service configuration chooses an upstream. No request-origin
// forwarding and no tenant database URL, API key or arbitrary host in this table.
type Channel = "WORKSPACE" | "GATEWAY" | "AI";
type MailPeer = { origin:string; secret:string; staging:boolean; route?:string };
const routeId = /^[0-9a-f]{32}$/;
const privateKey = /^[a-f0-9]{64}$/;
function productionPeer(env:Env, channel:Channel, project?:string, ownerRoute?:string): MailPeer | null {
  if(ownerRoute!==undefined && (channel!=="WORKSPACE" || !routeId.test(ownerRoute) ||
     env.ZOEMAIL_WORKSPACE_OWNER_ROUTING_ENABLED!=="1" || env.ZOEMAIL_RUNTIME_LOGIN || env.ZOEMAIL_BUSINESS))return null;
  if(!accountsProductionMailEnabled(env) || env.ZOEMAIL_RETENTION_ONLY==="1" ||
     env[channel==="GATEWAY"?"ZOEMAIL_FORMS_ENABLED":"ZOEMAIL_"+channel+"_ENABLED"]!=="1") return null;
  const forbidden = [env.AUTH_SECRET,env.NEXTAUTH_SECRET,env.ZOESKOUL_BUILD_HANDOFF_SECRET,
    env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET,env.ZOEBUILD_FLY_RECEIVER_AUTHORITY_SECRET,
    env.ZOEMAIL_UNSUBSCRIBE_SECRET,env.ZOEMAIL_KEY_ID && env["ZOEMAIL_KEY_"+env.ZOEMAIL_KEY_ID]];
  const table = env["ZOEMAIL_"+channel+"_ROUTES"];
  const peer=(route:string,secret:string) => ({
    origin:channel==="AI"?"http://zoebuild:3004":"http://zoemail-"+route+":3006",secret,staging:false,route,
  });
  if(env.ZOEMAIL_RUNTIME_LOGIN || env.ZOEMAIL_BUSINESS) {
    const route=env.ZOEMAIL_RUNTIME_LOGIN?.slice("zoe_mail_tenant_".length);
    const secret=env["ZOEMAIL_"+channel+"_SECRET"];
    if(table!==undefined || !mailProductionRuntimeConfigured(env) || !route || !routeId.test(route) ||
       !secret || !privateKey.test(secret) || forbidden.includes(secret) ||
       ["AI","GATEWAY","WORKSPACE"].some(c=>c!==channel && env["ZOEMAIL_"+c+"_SECRET"]===secret))return null;
    return peer(route,secret);
  }
  if(!table || table.length>1000000 || !project || env["ZOEMAIL_"+channel+"_SECRET"]!==undefined)return null;
  try {
    const rows=JSON.parse(table);
    if(!Array.isArray(rows) || rows.length>1024)return null;
    const projects=new Set<string>(), routes=new Set<string>(), secrets=new Set<string>();
    let result: MailPeer | null=null;
    let ownerPeer: MailPeer | null=null;
    for(const row of rows) {
      if(!row || Object.keys(row).sort().join(",")!=="projects,route,secret" ||
        typeof row.route!=="string" || !routeId.test(row.route) || typeof row.secret!=="string" ||
        !privateKey.test(row.secret) || forbidden.includes(row.secret) || !Array.isArray(row.projects) ||
        row.projects.length<1 || row.projects.length>512 || routes.has(row.route) || secrets.has(row.secret))return null;
      routes.add(row.route);
      secrets.add(row.secret);
      if(row.route===ownerRoute)ownerPeer=peer(row.route,row.secret);
      for(const id of row.projects) {
        if(typeof id!=="string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) || projects.has(id))return null;
        projects.add(id);
        if(project===id)result=peer(row.route,row.secret);
      }
    }
    // An explicitly mapped project never falls back to another tenant.
    return ownerRoute!==undefined ? (result ? null : ownerPeer) : result;
  } catch { return null; }
}
export function mailProductionFormsEnabled(env:Env=process.env) {
  return mailProductionRuntimeConfigured(env) && !!productionPeer(env,"GATEWAY");
}
const localOrigin="http://127.0.0.1:3006";
const stagingOrigin="http://zoemail:3006";
// Fixed service DNS on the private form network, never a request-supplied URL.
export function mailApplicationGateway(env:Env=process.env,project?:string):MailPeer|null {
  if(env.NODE_ENV==="production" && env.ZOEMAIL_PRODUCTION_ENABLED==="1")return productionPeer(env,"GATEWAY",project);
  const secret=env.ZOEMAIL_GATEWAY_SECRET;
  if(!secret || secret.length<40 || [env.AUTH_SECRET,env.NEXTAUTH_SECRET,env.ZOEMAIL_AI_SECRET,
    env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET,env.ZOEBUILD_FLY_RECEIVER_AUTHORITY_SECRET].includes(secret))return null;
  if(env.NODE_ENV==="development" || env.NODE_ENV==="test")return {origin:localOrigin,secret,staging:false};
  if(accountsStagingMailEnabled(env) && env.ZOEMAIL_STAGING_FORMS_ENABLED==="1" && /^[a-f0-9]{64}$/.test(secret))
    return {origin:stagingOrigin,secret,staging:true};
  return null;
}
export function mailStagingFormsEnabled(env:Env=process.env) {
  return mailStagingRuntimeConfigured(env) && env.ZOEMAIL_STAGING_MAILBOX_ENABLED==="1" &&
    mailApplicationGateway(env)?.staging===true;
}
export function mailManualStudioEnabled(env:Env=process.env) {
  return mailStagingManualStudioEnabled(env) ||
    (mailProductionRuntimeConfigured(env) && env.ZOEMAIL_PRODUCTION_STUDIO==="1");
}
export function mailStagingManualStudioEnabled(env:Env=process.env) {
  return mailStagingRuntimeConfigured(env) && env.ZOEMAIL_STAGING_STUDIO_ENABLED==="1";
}
// Explicitly closed to private application notifications, acknowledgment and
// outbound delivery until their own runtime/entitlement acceptance.
export function stagingInquiryAllowed(kind:unknown,acknowledge:unknown,privateApp=false) {
  return kind==="inquiry" && acknowledge!==true && !privateApp;
}
export const mailWorkspaceServicePath="/api/internal/workspace";
export const MAIL_WORKSPACE_MAX_BYTES=6_000_000;
export function mailWorkspaceGateway(env:Env=process.env,project?:string):MailPeer|null {
  if(env.NODE_ENV==="production" && env.ZOEMAIL_PRODUCTION_ENABLED==="1")return productionPeer(env,"WORKSPACE",project);
  const secret=env.ZOEMAIL_WORKSPACE_SECRET;
  if(env.ZOEMAIL_WORKSPACE_ENABLED!=="1" || !/^[a-f0-9]{64}$/.test(secret??"") ||
    [env.AUTH_SECRET,env.NEXTAUTH_SECRET,env.ZOEMAIL_GATEWAY_SECRET,env.ZOEMAIL_AI_SECRET,env.ZOESKOUL_BUILD_HANDOFF_SECRET,
     env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET,env.ZOEBUILD_FLY_RECEIVER_AUTHORITY_SECRET].includes(secret))return null;
  if(env.NODE_ENV==="development")return {origin:localOrigin,secret:secret!,staging:false};
  if(accountsStagingMailEnabled(env))return {origin:stagingOrigin,secret:secret!,staging:true};
  return null;
}
/** Server-only caller supplies a route derived from a verified personal business.
 * Never pass a browser-supplied route. The tenant still authorizes every action.
 * This is not tenant provisioning: only preconfigured peers can be selected. */
export function mailWorkspaceOwnerGateway(env:Env,project:string,ownerRoute:string):MailPeer|null {
  if(!/^[A-Za-z0-9_-]{1,128}$/.test(project))return null;
  return productionPeer(env,"WORKSPACE",project,ownerRoute);
}
export function mailApplicationRequestAllowed(req:Request,gateway:NonNullable<ReturnType<typeof mailApplicationGateway>>,path=mailApplicationServicePath) {
  const u=new URL(gateway.origin),requested=new URL(req.url);
  if(requested.pathname!==path || requested.search || requested.hash || req.method!=="POST" || req.headers.get("host")!==u.host || req.headers.get("content-type")!=="application/json" ||
    ["origin","cookie","authorization","forwarded"].some(key=>req.headers.has(key)))return false;
  // Next may supply matching forwarded values on a direct HTTP request; no
  // public host, HTTPS ingress, or client-supplied forwarding authority.
  return ([["x-forwarded-host",u.host],["x-forwarded-proto","http"],["x-forwarded-port",u.port]] as const)
    .every(([key,expected])=>!req.headers.has(key)||req.headers.get(key)===expected);
}

/** Private ZoeBuild metering bridge. Mail never receives a provider key. */
export const mailAiServicePath="/api/zoemail";
export function mailAiGateway(env:Env=process.env,project?:string):MailPeer|null {
  if(env.NODE_ENV==="production" && env.ZOEMAIL_PRODUCTION_ENABLED==="1")return productionPeer(env,"AI",project);
  const secret=env.ZOEMAIL_AI_SECRET;
  if(env.ZOEMAIL_AI_ENABLED!=="1" || !secret || secret.length<40 ||
    [env.AUTH_SECRET,env.NEXTAUTH_SECRET,env.ZOEMAIL_GATEWAY_SECRET,env.ZOEMAIL_WORKSPACE_SECRET,
      env.ZOESKOUL_BUILD_HANDOFF_SECRET,env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET,env.ZOEBUILD_FLY_RECEIVER_AUTHORITY_SECRET].includes(secret))return null;
  if(env.NODE_ENV==="development" || env.NODE_ENV==="test")return {origin:"http://127.0.0.1:3004",secret,staging:false};
  return null;
}
