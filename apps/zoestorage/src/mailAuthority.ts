import type {Pool} from 'pg'
import {createHash} from 'node:crypto'
import {createMailObjectIdentity,MAIL_PAYLOAD_LIMITS,validateMailInventory,type MailPayloadKind,type MailObjectScope,type MailPrivateObjectReference} from '@zoeskoul/storage-core/mailIdentity'
import type {createCloudflareR2MailObjectStore} from '@zoeskoul/storage-core/cloudflareR2ObjectStore'
import {validMailGrant,type MailOperation} from '@zoeskoul/storage-client/mail'

type Port=Pick<ReturnType<typeof createCloudflareR2MailObjectStore>,'readVerified'|'putVerified'>&Partial<Pick<ReturnType<typeof createCloudflareR2MailObjectStore>,'inventory'>>
type Row={tenantId:string;objectKey:string;namespace:string;kind:string;sha256:string;byteLength:number}
function requireAccess(ok:unknown):asserts ok{if(!ok)throw Error('STORAGE_MAIL_REFUSED')}
const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex')

export function mailAuthority(db:Pool,namespace:string,port:(scope:MailObjectScope)=>Port){
  async function claimRow(token:string,operation:MailOperation,signal:AbortSignal){
    requireAccess(validMailGrant(token))
    signal.throwIfAborted()
    const result=await db.query<Row>('SELECT * FROM public.mail_storage_claim($1::uuid,$2)',[token,operation])
    requireAccess(result.rowCount===1)
    const row=result.rows[0]!
    requireAccess(row.namespace===namespace&&Object.hasOwn(MAIL_PAYLOAD_LIMITS,row.kind))
    const scope={tenantId:row.tenantId,kind:row.kind as MailPayloadKind,maxBytes:MAIL_PAYLOAD_LIMITS[row.kind as MailPayloadKind]}
    const check=async()=>{
      signal.throwIfAborted()
      const current=await db.query<{allowed:boolean}>('SELECT public.mail_storage_check($1::uuid,$2) AS allowed',[token,operation])
      requireAccess(current.rows[0]?.allowed===true)
      signal.throwIfAborted()
    }
    return {row,check,scope}
  }
  async function claim(token:string,operation:Exclude<MailOperation,'inventory'>,signal:AbortSignal){
    const {row,check,scope}=await claimRow(token,operation,signal)
    const ref=await createMailObjectIdentity(scope).validatedReference({version:1,objectKey:row.objectKey,sha256:row.sha256,byteLength:row.byteLength})
    return {ref,check,scope}
  }
  return {
    async ready(){
      const result=await db.query(`SELECT 1 WHERE
        has_function_privilege('public.mail_storage_claim(uuid,text)','EXECUTE')
        AND has_function_privilege('public.mail_storage_check(uuid,text)','EXECUTE')
        AND has_function_privilege('public.mail_storage_prune()','EXECUTE')
        AND NOT has_function_privilege('public.mail_storage_inventory_issue(text,text)','EXECUTE')
        AND NOT has_table_privilege('"ZoeStorageMailGrant"','SELECT,INSERT,UPDATE,DELETE')
        AND NOT has_table_privilege('"MailTenant"','SELECT,INSERT,UPDATE,DELETE')
        AND NOT has_any_column_privilege('"MailTenant"','SELECT,INSERT,UPDATE,REFERENCES')
        AND NOT has_any_column_privilege('"MailPrivateObject"','SELECT,INSERT,UPDATE,REFERENCES')
        AND NOT has_any_column_privilege('"ZoeStorageMailGrant"','SELECT,INSERT,UPDATE,REFERENCES')`)
      return result.rowCount===1
    },
    async inventory(token:string,signal:AbortSignal){
      const {row,scope,check}=await claimRow(token,'inventory',signal)
      requireAccess(row.objectKey===''&&row.sha256===''&&row.byteLength===0&&scope.kind==='message')
      await check()
      const store=port(scope);requireAccess(store.inventory)
      const items=await validateMailInventory(scope.tenantId,await store.inventory())
      await check()
      return items
    },
    async audit(token:string,signal:AbortSignal){
      const {ref,scope,check}=await claim(token,'audit',signal)
      await check()
      const bytes=await port(scope).readVerified(ref)
      requireAccess(bytes.length===ref.byteLength&&digest(bytes)===ref.sha256)
      await check()
      return {sha256:ref.sha256}
    },
    async read(token:string,signal:AbortSignal){
      const {ref,check,scope}=await claim(token,'read',signal)
      await check()
      const bytes=Buffer.from(await port(scope).readVerified(ref))
      requireAccess(bytes.length===ref.byteLength&&digest(bytes)===ref.sha256)
      await check()
      return {bytes,sha256:ref.sha256}
    },
    async put(token:string,readBody:(ref:MailPrivateObjectReference)=>Promise<Buffer>,signal:AbortSignal){
      const {ref,check,scope}=await claim(token,'put',signal)
      const bytes=await readBody(ref)
      requireAccess(bytes.length===ref.byteLength&&digest(bytes)===ref.sha256)
      await check()
      const result=await port(scope).putVerified(ref,bytes)
      requireAccess(result==='created'||result==='already-exists')
      await check()
      return {result,sha256:ref.sha256}
    }
  }
}
