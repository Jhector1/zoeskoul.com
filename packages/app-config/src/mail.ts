import {mailProductionRuntimeConfigured,accountsStagingMailEnabled,mailStagingRuntimeConfigured} from "./accounts";
type Env=Readonly<Record<string,string|undefined>>;
export const mailApplicationServicePath="/api/application";
const localOrigin="http://127.0.0.1:3006";
const stagingOrigin="http://zoemail:3006";
// Fixed service DNS on the private form network, never a request-supplied URL.
export function mailApplicationGateway(env:Env=process.env) {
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
export function mailWorkspaceGateway(env:Env=process.env) {
  const secret=env.ZOEMAIL_WORKSPACE_SECRET;
  if(env.ZOEMAIL_WORKSPACE_ENABLED!=="1" || !/^[a-f0-9]{64}$/.test(secret??"") ||
    [env.AUTH_SECRET,env.NEXTAUTH_SECRET,env.ZOEMAIL_GATEWAY_SECRET,env.ZOEMAIL_AI_SECRET,env.ZOESKOUL_BUILD_HANDOFF_SECRET,
     env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET,env.ZOEBUILD_FLY_RECEIVER_AUTHORITY_SECRET].includes(secret))return null;
  if(env.NODE_ENV==="development")return {origin:localOrigin,secret:secret!,staging:false};
  if(accountsStagingMailEnabled(env))return {origin:stagingOrigin,secret:secret!,staging:true};
  return null;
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

/** Mail AI is a local acceptance bridge, never a browser API or a provider client. */
export const mailAiServicePath="/api/zoemail";
export function mailAiGateway(env:Env=process.env) {
  const secret=env.ZOEMAIL_AI_SECRET;
  if(env.ZOEMAIL_AI_ENABLED!=="1" || !secret || secret.length<40 ||
    [env.AUTH_SECRET,env.NEXTAUTH_SECRET,env.ZOEMAIL_GATEWAY_SECRET,env.ZOEMAIL_WORKSPACE_SECRET,
      env.ZOESKOUL_BUILD_HANDOFF_SECRET,env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET,env.ZOEBUILD_FLY_RECEIVER_AUTHORITY_SECRET].includes(secret))return null;
  if(env.NODE_ENV==="development" || env.NODE_ENV==="test")return {origin:"http://127.0.0.1:3004",secret,staging:false};
  return null;
}
