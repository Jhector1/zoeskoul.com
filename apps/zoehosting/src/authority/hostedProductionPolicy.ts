import {isNativePreviewEditorIngress,resolveNativePreviewEditorConfig} from "../../../zoebuild/src/lib/build/reactPreviewApplicationOrigin";

// Global production infrastructure policy. Ownership is always established by the caller's database read; this module never grants ownership.
export type HostedEnv=Readonly<Record<string,string|undefined>>;
const ID=/^[A-Za-z0-9_-]{4,128}$/;
const LABEL=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SUFFIX=new Set(["com","net","org","site","app","dev"]);
function originHost(origin:string|undefined):string|null {
  const m=origin?.match(/^https:\/\/([a-z0-9.-]+)$/);
  if(!m || m[0]!==origin) return null;
  const labels=m[1].split(".");
  return m[1].length<=253 && labels.length>=2 && labels.every(l=>LABEL.test(l)&&!l.startsWith("xn--")) && SUFFIX.has(labels[labels.length-1]) ? m[1]:null;
}
export function productionHostedConfig(env:HostedEnv) {
  if(env.NODE_ENV!=="production" || env.ZOEBUILD_HOSTED_FENCED_PRODUCTION!=="1" || env.ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY!=="1") return null;
  const publicOrigin=env.ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN??"", controlOrigin=env.ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN??"";
  const domain=originHost(publicOrigin), control=originHost(controlOrigin);
  if(!domain||!control||domain.split(".").length!==2||domain===control.split(".").slice(-2).join(".")) return null;
  return {publicOrigin,controlOrigin,domain};
}
export function productionHostedSelection(projectId:string,env:HostedEnv){
  const cfg=productionHostedConfig(env);
  return cfg&&ID.test(projectId)&&!projectId.startsWith("-")?{...cfg,projectId}:null;
}
/** Shape and policy only, never authorization. The owner must come from an
 * authenticated session or a database relation, not an HTTP payload. */
export function productionHostedScope(projectId:string,ownerId:string|null|undefined,env:HostedEnv){
  const cfg=productionHostedSelection(projectId,env);
  return cfg&&typeof ownerId==="string"&&ID.test(ownerId)&&!ownerId.startsWith("-")?{...cfg,ownerId}:null;
}
export function productionHostedUiAllowed(projectId:string,userId:string|null|undefined,stackId:string|null|undefined,env:HostedEnv){
  const p=productionHostedScope(projectId,userId,env);
  return !!p && stackId==="tanstack-start-v1";
}
/** Next may reconstruct request.url using its private listener. The editor
 * ingress already validates the fixed Host and forwarded protocol; reuse that
 * boundary, never derive hosting authority from a request-supplied origin.
 * Mutation callers must still perform their independent CSRF and owner checks. */
export function productionHostedRequest(request:Request,projectId:string,env:HostedEnv){
  const p=productionHostedSelection(projectId,env);
  if(!p||env.APP_ORIGIN!==p.controlOrigin)return null;
  try{
    const editor=resolveNativePreviewEditorConfig(env);
    if(editor.editorOrigin!==p.controlOrigin)return null;
    const ingress={host:request.headers.get("host"),forwardedHost:request.headers.get("x-forwarded-host"),forwardedProto:request.headers.get("x-forwarded-proto")};
    return ingress.forwardedProto==="https"&&isNativePreviewEditorIngress(ingress,editor)?p:null;
  }catch{return null;}
}
export function productionControlArgs(projectId:string,operation:"admit-runtime"|"fenced-ack"|"fenced-apply"|"prepare-runtime"|"renew-runtime-grant"|"renew-route-grant"|"commit-runtime"|"renewal-owner-status"){
  if(!ID.test(projectId)||projectId.startsWith("-")||!["admit-runtime","fenced-ack","fenced-apply","prepare-runtime","renew-runtime-grant","renew-route-grant","commit-runtime","renewal-owner-status"].includes(operation))throw new Error("PRODUCTION_CONTROL_INPUT_INVALID");
  if(operation==="renewal-owner-status"&&projectId!=="renewal-service")throw Error("PRODUCTION_RENEWAL_STATUS_SCOPE");
  const renewalOnly=process.env.ZOEBUILD_HOSTED_GRANT_RENEWAL_PROCESS==="1";
  if(renewalOnly&&operation!=="renew-runtime-grant"&&operation!=="renew-route-grant"&&operation!=="renewal-owner-status")throw Error("PRODUCTION_RENEWAL_COMMAND_DENIED");
  const key=renewalOnly?"/run/secrets/zoebuild_hosting_renewal_key":"/run/secrets/zoebuild_hosting_control_key";
  return ["-T","-F","/dev/null","-i",key,"-o","IdentitiesOnly=yes","-o","IdentityAgent=none","-o","BatchMode=yes","-o","StrictHostKeyChecking=yes","-o","UserKnownHostsFile=/run/secrets/zoebuild_hosting_known_hosts","-o","GlobalKnownHostsFile=/dev/null","-o","ClearAllForwardings=yes","-o","ConnectTimeout=10","-o","ServerAliveInterval=15","-o","ServerAliveCountMax=2","zoebuild-publish@85.239.233.177",`${operation} ${projectId}`];
}
