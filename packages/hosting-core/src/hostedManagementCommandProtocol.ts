import type {PendingHostedPublication,HostedPublicationTarget} from "./hostedPublicationRecovery";

export const HOSTED_MANAGEMENT_PROVIDER="zoebuild-hosted-management-command-v1";
export type HostedManagementAction="unpublish"|"restore"|"recover"|"retry";
type Input=PendingHostedPublication & {ownerId:string};
type Base={kind:typeof HOSTED_MANAGEMENT_PROVIDER;ownerId:string;projectId:string;operationId:string;expectedGeneration:string;request:HostedManagementAction};
export type HostedManagementMetadata=Base & ({action:"unpublish";target:null}|{action:"publish"|"rollback";target:HostedPublicationTarget});
const ID=/^[A-Za-z0-9_-]{4,128}$/;
const SHA=/^[a-f0-9]{64}$/;
const generation=/^(0|[1-9][0-9]{0,18})$/;
const MAX=9223372036854775807n;
const requests=new Set(["unpublish","restore","recover","retry"]);
export function decodeHostedManagementMetadata(value:unknown,scope:{ownerId:string;projectId:string}):HostedManagementMetadata {
 const m=value as HostedManagementMetadata|null;
 if(!m||typeof m!=="object"||Object.keys(m).length!==8||m.kind!==HOSTED_MANAGEMENT_PROVIDER||m.ownerId!==scope.ownerId||m.projectId!==scope.projectId||
   ![m.ownerId,m.projectId,m.operationId].every(v=>typeof v==="string"&&ID.test(v))||typeof m.expectedGeneration!=="string"||!generation.test(m.expectedGeneration)||BigInt(m.expectedGeneration)>=MAX||!requests.has(m.request))throw Error("HOSTED_MANAGEMENT_COMMAND_INVALID");
 if(m.action==="unpublish"){
  if(m.target!==null||!(m.request==="unpublish"||m.request==="recover"))throw Error("HOSTED_MANAGEMENT_COMMAND_INVALID");
 }else{
  const t=m.target;
  if((m.action!=="publish"&&m.action!=="rollback")||!t||typeof t!=="object"||Object.keys(t).length!==4||
    typeof t.deploymentId!=="string"||!ID.test(t.deploymentId)||!Number.isSafeInteger(t.sourceVersion)||t.sourceVersion<1||
    typeof t.artifactHash!=="string"||!SHA.test(t.artifactHash)||typeof t.objectSha256!=="string"||!SHA.test(t.objectSha256)||
    (m.action==="publish"?m.request!=="recover":!["restore","recover","retry"].includes(m.request)))throw Error("HOSTED_MANAGEMENT_COMMAND_INVALID");
 }
 return m;
}
export function hostedManagementMetadata(request:HostedManagementAction,input:Input):HostedManagementMetadata{
 return decodeHostedManagementMetadata({kind:HOSTED_MANAGEMENT_PROVIDER,ownerId:input.ownerId,projectId:input.projectId,
  operationId:input.operationId,expectedGeneration:input.expectedGeneration.toString(),request,action:input.action,target:input.target},input);
}
export function hostedManagementInput(m:HostedManagementMetadata):Input{
 const fields={ownerId:m.ownerId,projectId:m.projectId,operationId:m.operationId,expectedGeneration:BigInt(m.expectedGeneration)};
 return m.action==="unpublish"?{...fields,action:"unpublish",target:null}:{...fields,action:m.action,target:m.target};
}
