import {readPrivateR2Configuration} from "./cloudflareR2ServerConfig";
import {createCloudflareR2MailObjectStore,type MailPrivateObjectKind} from "./cloudflareR2ObjectStore";
export type {MailPrivateObjectReference} from "./cloudflareR2ObjectStore";

export function mailObjects(scope:{tenantId:string;kind:MailPrivateObjectKind;maxBytes:number}){
  const config=readPrivateR2Configuration("mail");
  return {namespace:config.accountId+"/"+config.bucket,port:createCloudflareR2MailObjectStore(config,scope)};
}
