// Keep the existing tenant database login; the storage service cannot issue
// Mail grants or read Mail tables. Remote errors never trigger local R2 access.
import {mailObjects} from "@zoeskoul/storage-core/mail";
import {MAIL_PAYLOAD_LIMITS,type MailPayloadKind} from "@zoeskoul/storage-core/mailIdentity";
import {remoteMailObjects} from "@zoeskoul/storage-client/mail";
import {db} from "./store";

export function storage(tenantId:string,kind:MailPayloadKind){
  const mode=process.env.ZOEMAIL_STORAGE_MODE;
  if(mode===undefined||mode==="local")return mailObjects({tenantId,kind,maxBytes:MAIL_PAYLOAD_LIMITS[kind]});
  if(mode!=="remote")throw Error("MAIL_STORAGE_CONFIGURATION");
  const namespace=process.env.ZOEMAIL_STORAGE_NAMESPACE;
  if(!namespace)throw Error("MAIL_STORAGE_CONFIGURATION");
  return remoteMailObjects(tenantId,kind,namespace,async(operation,ref)=>{
    const [row]=await db().$queryRaw<{token:string|null}[]>`SELECT public.mail_storage_issue(
      ${tenantId},${ref.objectKey},${namespace},${kind},${ref.sha256},${ref.byteLength}::integer,${operation})::text AS token`;
    return row?.token;
  });
}
