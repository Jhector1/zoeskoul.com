// Keep the existing tenant database login; the storage service cannot issue
// Mail grants or read Mail tables. Remote errors never trigger local R2 access.
import {mailObjects} from "@zoeskoul/storage-core/mail";
import {MAIL_PAYLOAD_LIMITS,type MailPayloadKind,type MailPrivateObjectReference} from "@zoeskoul/storage-core/mailIdentity";
import {remoteMailObjects,remoteMailInventory,type MailOperation} from "@zoeskoul/storage-client/mail";
import {db} from "./store";

async function issue(tenantId:string,namespace:string,kind:MailPayloadKind,operation:Exclude<MailOperation,'inventory'>,ref:MailPrivateObjectReference){
  const [row]=await db().$queryRaw<{token:string|null}[]>`SELECT public.mail_storage_issue(
      ${tenantId},${ref.objectKey},${namespace},${kind},${ref.sha256},${ref.byteLength}::integer,${operation})::text AS token`;
  return row?.token;
}
function storageMode(){
  const mode=process.env.ZOEMAIL_STORAGE_MODE;
  if(mode===undefined&&process.env.ZOESTORAGE_INTERNAL_URL!==undefined)throw Error("MAIL_STORAGE_CONFIGURATION");
  return mode;
}
export function storage(tenantId:string,kind:MailPayloadKind){
  const mode=storageMode();
  if(mode===undefined||mode==="local")return mailObjects({tenantId,kind,maxBytes:MAIL_PAYLOAD_LIMITS[kind]});
  if(mode!=="remote")throw Error("MAIL_STORAGE_CONFIGURATION");
  const namespace=process.env.ZOEMAIL_STORAGE_NAMESPACE;
  if(!namespace)throw Error("MAIL_STORAGE_CONFIGURATION");
  return remoteMailObjects(tenantId,kind,namespace,(operation,ref)=>issue(tenantId,namespace,kind,operation,ref));
}
export function inventoryStorage(tenantId:string){
  const mode=storageMode();
  if(mode===undefined||mode==="local"){
    const {namespace,port}=mailObjects({tenantId,kind:"message",maxBytes:MAIL_PAYLOAD_LIMITS.message});
    return {namespace,inventory:()=>port.inventory(),async verify(kind:MailPayloadKind,ref:MailPrivateObjectReference){
      const scoped=mailObjects({tenantId,kind,maxBytes:MAIL_PAYLOAD_LIMITS[kind]});
      if(scoped.namespace!==namespace)throw Error("MAIL_R2_NAMESPACE_CHANGED");
      await scoped.port.readVerified(ref);
    }};
  }
  const namespace=process.env.ZOEMAIL_STORAGE_NAMESPACE;
  if(mode!=="remote"||!namespace)throw Error("MAIL_STORAGE_CONFIGURATION");
  return remoteMailInventory(tenantId,namespace,async()=>{
    const [row]=await db().$queryRaw<{token:string|null}[]>`SELECT public.mail_storage_inventory_issue(${tenantId},${namespace})::text AS token`;
    return row?.token;
  },(kind,ref)=>issue(tenantId,namespace,kind,"audit",ref));
}
