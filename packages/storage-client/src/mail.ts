// A database-issued bearer conveys one exact journal operation. No shared
// Mail signing secret, R2 credentials or tenant assertion travels on the wire.
import {createHash} from 'node:crypto'
import {createMailObjectIdentity,MAIL_PAYLOAD_LIMITS,MAIL_INVENTORY_RESPONSE_MAX,validateMailInventory,type MailPayloadKind,type MailPrivateObjectReference} from '@zoeskoul/storage-core/mailIdentity'

export const mailRoutes={read:'/v1/mail/read',put:'/v1/mail/put',inventory:'/v1/mail/inventory',audit:'/v1/mail/audit'} as const
export type MailOperation=keyof typeof mailRoutes
export type MailPersistenceOperation='read'|'put'
export const mailGrantHeader='x-storage-mail-grant'
export function validMailGrant(value:unknown):value is string{
  return typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)
}
function fail():never{throw Error('STORAGE_MAIL_UNAVAILABLE')}
function validate(kind:MailPayloadKind,ref:MailPrivateObjectReference){
  if(!Object.hasOwn(MAIL_PAYLOAD_LIMITS,kind)||ref.version!==1||!Number.isSafeInteger(ref.byteLength)||
    ref.byteLength<1||ref.byteLength>MAIL_PAYLOAD_LIMITS[kind]||!/^[a-f0-9]{64}$/.test(ref.sha256))fail()
}
function digest(bytes:Uint8Array){return createHash('sha256').update(bytes).digest('hex')}
function mailOrigin(){
  const origin=process.env.ZOESTORAGE_INTERNAL_URL
  if(!origin||!/^http:\/\/(?:zoestorage|127\.0\.0\.1):[1-9]\d{0,4}$/.test(origin))fail()
  return origin
}
async function request(operation:MailOperation,token:string,body:Buffer,signal?:AbortSignal){
  const origin=mailOrigin()
  if(!validMailGrant(token))fail()
  const timeout=AbortSignal.timeout(100_000)
  const response=await fetch(origin+mailRoutes[operation],{method:'POST',body:Uint8Array.from(body),
    headers:{'content-type':'application/octet-stream',[mailGrantHeader]:token},
    signal:signal?AbortSignal.any([timeout,signal]):timeout,redirect:'error',cache:'no-store'})
  if(!response.ok){await response.body?.cancel();fail()}
  return response
}
export async function putMailObject(token:string,kind:MailPayloadKind,input:MailPrivateObjectReference,bytes:Uint8Array,signal?:AbortSignal){
  const ref={...input}
  validate(kind,ref)
  if(bytes.byteLength!==ref.byteLength)fail()
  const body=Buffer.from(bytes)
  if(digest(body)!==ref.sha256)fail()
  const response=await request('put',token,body,signal)
  const result=response.headers.get('x-storage-result')
  if(response.status!==204||response.headers.get('x-storage-digest')!==ref.sha256||
      (result!=='created'&&result!=='already-exists')){await response.body?.cancel();fail()}
  return result
}
export async function readMailObject(token:string,kind:MailPayloadKind,input:MailPrivateObjectReference,signal?:AbortSignal){
  const ref={...input}
  validate(kind,ref)
  const response=await request('read',token,Buffer.alloc(0),signal)
  if(response.status!==200||!response.body||response.headers.get('content-length')!==String(ref.byteLength)||
    response.headers.get('x-storage-digest')!==ref.sha256){await response.body?.cancel();fail()}
  const out=Buffer.alloc(ref.byteLength),reader=response.body.getReader()
  let offset=0
  try{
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      if(offset+value.length>out.length)fail()
      out.set(value,offset);offset+=value.length
    }
  }finally{await reader.cancel()}
  if(offset!==out.length||digest(out)!==ref.sha256)fail()
  return out
}

// The product issues the grant using its own tenant database login. Only a
// journal-authorized ticket and bounded bytes cross the private HTTP boundary.
export function remoteMailObjects(tenantId:string,kind:MailPayloadKind,namespace:string,
  issue:(operation:MailPersistenceOperation,ref:MailPrivateObjectReference)=>Promise<string|null|undefined>){
  mailOrigin()
  if(!/^[a-f0-9]{32}\/zoemail-r2(?:-[a-z0-9]+)*$/.test(namespace)||!Object.hasOwn(MAIL_PAYLOAD_LIMITS,kind))fail()
  const identity=createMailObjectIdentity({tenantId,kind,maxBytes:MAIL_PAYLOAD_LIMITS[kind]})
  async function ticket(operation:MailPersistenceOperation,ref:MailPrivateObjectReference){
    const token=await issue(operation,ref)
    if(!validMailGrant(token))fail()
    return token
  }
  return {namespace,port:{
    referenceFor:identity.referenceFor,
    async putVerified(input:MailPrivateObjectReference,bytes:Uint8Array){
      const snapshot=Uint8Array.from(bytes)
      const ref=await identity.validatedReference(input)
      if(snapshot.length!==ref.byteLength||digest(snapshot)!==ref.sha256)fail()
      return putMailObject(await ticket('put',ref),kind,ref,snapshot)
    },
    async readVerified(input:MailPrivateObjectReference){
      const ref=await identity.validatedReference(input)
      return readMailObject(await ticket('read',ref),kind,ref)
    }
  }}
}

// Inventory only reveals bounded key/length metadata. Audit verifies pending
// objects without returning payload bytes or conferring normal read access.
export function remoteMailInventory(tenantId:string,namespace:string,
  issueList:()=>Promise<string|null|undefined>,
  issueAudit:(kind:MailPayloadKind,ref:MailPrivateObjectReference)=>Promise<string|null|undefined>){
  mailOrigin()
  if(!/^[a-f0-9]{32}\/zoemail-r2(?:-[a-z0-9]+)*$/.test(namespace))fail()
  return {namespace,
    async inventory(){
      const token=await issueList();if(!validMailGrant(token))fail()
      const response=await request('inventory',token,Buffer.alloc(0))
      const size=Number(response.headers.get('content-length'))
      if(response.status!==200||response.headers.get('content-type')!=='application/json'||!response.body||
        !Number.isSafeInteger(size)||size<2||size>MAIL_INVENTORY_RESPONSE_MAX){await response.body?.cancel();fail()}
      const out=Buffer.alloc(size),reader=response.body.getReader();let offset=0
      try{for(;;){const {done,value}=await reader.read();if(done)break;if(offset+value.length>size)fail();out.set(value,offset);offset+=value.length}}
      finally{await reader.cancel()}
      if(offset!==size)fail()
      return validateMailInventory(tenantId,JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(out)))
    },
    async verify(kind:MailPayloadKind,input:MailPrivateObjectReference){
      if(!Object.hasOwn(MAIL_PAYLOAD_LIMITS,kind))fail()
      const ref=await createMailObjectIdentity({tenantId,kind,maxBytes:MAIL_PAYLOAD_LIMITS[kind]}).validatedReference(input)
      const token=await issueAudit(kind,ref);if(!validMailGrant(token))fail()
      const response=await request('audit',token,Buffer.alloc(0))
      if(response.status!==204||response.headers.get('x-storage-digest')!==ref.sha256){await response.body?.cancel();fail()}
    }
  }
}
