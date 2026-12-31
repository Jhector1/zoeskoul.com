// Run only after the disposable storage_upgrade rehearsal and role setup.
// Actual PostgreSQL logins + HTTP grant transport, synthetic object bytes only.
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {once} from 'node:events'
import type {AddressInfo} from 'node:net'
import {resolve} from 'node:path'
import {Pool} from 'pg'
import {createMailObjectIdentity,MAIL_PAYLOAD_LIMITS} from '@zoeskoul/storage-core/mailIdentity'
import {putMailObject,readMailObject,remoteMailObjects,remoteMailInventory,type MailOperation} from '@zoeskoul/storage-client/mail'
import {gateway} from './src/http'
import {mailAuthority} from './src/mailAuthority'

const root=process.env.STORAGE_FIXTURE_ROOT
assert(root&&root.startsWith(resolve('.cache')+'/rehearse.')&&/\/rehearse\.[A-Za-z0-9]{8}$/.test(root))
const settings={host:'127.0.0.1',port:58438,database:'storage_upgrade'}
const admin=new Pool({...settings,user:'storage_test'})
const pools:Pool[]=[]
let api:ReturnType<typeof gateway>|undefined
const previous=process.env.ZOESTORAGE_INTERNAL_URL
try{
  const result=await admin.query('SELECT current_database() AS db, session_user AS login, current_setting(\'data_directory\') AS directory')
  assert.deepEqual(result.rows,[{db:'storage_upgrade',login:'storage_test',directory:root+'/db'}])
  const password=()=>randomBytes(32).toString('hex')
  const a=password(),b=password(),s=password()
  await admin.query(`CREATE ROLE storage_mail_wire_a LOGIN PASSWORD '${a}' IN ROLE zoe_mail_runtime`)
  await admin.query(`CREATE ROLE storage_mail_wire_b LOGIN PASSWORD '${b}' IN ROLE zoe_mail_runtime`)
  await admin.query(`ALTER ROLE zoestorage_runtime PASSWORD '${s}'`)
  const tenant=new Pool({...settings,user:'storage_mail_wire_a',password:a})
  const other=new Pool({...settings,user:'storage_mail_wire_b',password:b})
  const storage=new Pool({...settings,user:'zoestorage_runtime',password:s})
  pools.push(tenant,other,storage)
  await admin.query(`INSERT INTO public."MailTenant"(id,"ownerId","runtimeLogin",enabled) VALUES
    ('storage-wire-a','owner','storage_mail_wire_a',true),('storage-wire-b','owner','storage_mail_wire_b',true)`)
  const namespace='a'.repeat(32)+'/zoemail-r2-test'
  const scope={tenantId:'storage-wire-a',kind:'message' as const,maxBytes:MAIL_PAYLOAD_LIMITS.message}
  const bytes=Buffer.from('synthetic immutable mail')
  const ref=await createMailObjectIdentity(scope).referenceFor(bytes)
  await tenant.query(`INSERT INTO public."MailPrivateObject"("tenantId","objectKey",namespace,kind,sha256,"byteLength") VALUES ($1,$2,$3,$4,$5,$6)`,
    [scope.tenantId,ref.objectKey,namespace,scope.kind,ref.sha256,ref.byteLength])
  const issue=async(operation:MailOperation,db=tenant)=> (await db.query<{token:string|null}>(
    'SELECT public.mail_storage_issue($1,$2,$3,$4,$5,$6,$7)::text AS token',
    [scope.tenantId,ref.objectKey,namespace,scope.kind,ref.sha256,ref.byteLength,operation])).rows[0]?.token
  const ticket=async(operation:MailOperation)=>{const token=await issue(operation);assert(token);return token}
  assert.equal(await issue('read'),null)
  assert.equal(await issue('put',other),null)
  await assert.rejects(storage.query('SELECT * FROM public."MailPrivateObject"'))
  const inventoryTicket=async(db=tenant)=> (await db.query<{token:string|null}>(
    'SELECT public.mail_storage_inventory_issue($1,$2)::text AS token',[scope.tenantId,namespace])).rows[0]?.token
  assert.equal(await inventoryTicket(other),null)
  const extra=await createMailObjectIdentity(scope).referenceFor(Buffer.from('unjournaled'))
  const listing=[{key:ref.objectKey,bytes:ref.byteLength},{key:extra.objectKey,bytes:extra.byteLength}]
  let retained:Buffer|undefined, revoke=false,corrupt=false, writes=0,reads=0
  const mail=mailAuthority(storage,namespace,actual=>{
    assert.deepEqual(actual,scope)
    return {
      async inventory(){return listing},
      async putVerified(r,payload){
        assert.deepEqual(r,ref);assert.deepEqual(Buffer.from(payload),bytes)
        writes++
        if(retained){assert.deepEqual(retained,bytes);return 'already-exists'}
        retained=Buffer.from(payload);return 'created'
      },
      async readVerified(r){
        assert.deepEqual(r,ref);assert(retained);reads++
        if(revoke)await admin.query('UPDATE public."MailTenant" SET enabled=false WHERE id=$1',[scope.tenantId])
        return corrupt?Buffer.alloc(bytes.length):Buffer.from(retained)
      }
    }
  })
  api=gateway(storage,{build:'a'.repeat(64),ai:'b'.repeat(64)}, {
    async image(){throw Error('unused fixture')},async verify(){throw Error('unused fixture')}
  },mail)
  api.server.listen(0,'127.0.0.1');await once(api.server,'listening')
  process.env.ZOESTORAGE_INTERNAL_URL='http://127.0.0.1:'+(api.server.address() as AddressInfo).port
  assert.equal((await fetch(process.env.ZOESTORAGE_INTERNAL_URL+'/ready')).status,204)
  const remote=remoteMailObjects(scope.tenantId,scope.kind,namespace,async(operation,actual)=>{
    assert.deepEqual(actual,ref)
    return issue(operation)
  })
  const foreign=remoteMailObjects(scope.tenantId,scope.kind,namespace,operation=>issue(operation,other))
  await assert.rejects(foreign.port.putVerified(ref,bytes))
  await assert.rejects(remote.port.readVerified(ref))
  assert.deepEqual(await remote.port.referenceFor(bytes),ref)
  const first=await ticket('put')
  assert.equal(await putMailObject(first,scope.kind,ref,bytes),'created')
  await assert.rejects(putMailObject(first,scope.kind,ref,bytes))
  assert.equal(await remote.port.putVerified(ref,bytes),'already-exists')
  assert.equal(writes,2)
  const inventory=remoteMailInventory(scope.tenantId,namespace,()=>inventoryTicket(),async(kind,r)=>{
    return (await tenant.query<{token:string|null}>(
      'SELECT public.mail_storage_issue($1,$2,$3,$4,$5,$6,$7)::text AS token',
      [scope.tenantId,r.objectKey,namespace,kind,r.sha256,r.byteLength,'audit'])).rows[0]?.token
  })
  assert.deepEqual(await inventory.inventory(),listing)
  await inventory.verify('message',ref)
  await assert.rejects(inventory.verify('message',extra))
  assert.equal(await issue('read'),null)
  const changed=await tenant.query('UPDATE public."MailPrivateObject" SET "verifiedAt"=now() WHERE "tenantId"=$1 AND "objectKey"=$2',[scope.tenantId,ref.objectKey])
  assert.equal(changed.rowCount,1)
  const read=await ticket('read')
  assert.deepEqual(await readMailObject(read,scope.kind,ref),bytes)
  assert.deepEqual(await remote.port.readVerified(ref),bytes)
  await assert.rejects(readMailObject(read,scope.kind,ref))
  corrupt=true
  const bad=await ticket('read')
  await assert.rejects(readMailObject(bad,scope.kind,ref))
  corrupt=false;revoke=true
  const revoked=await ticket('read')
  await assert.rejects(readMailObject(revoked,scope.kind,ref))
  assert.equal(await issue('read'),null)
  assert.equal(reads,5)
  await assert.rejects(inventory.inventory())
  console.log('STORAGE_MAIL_INVENTORY_ACCEPTANCE=PASS')
  assert.deepEqual(retained,bytes)
  console.log('STORAGE_MAIL_HTTP_DATABASE_ACCEPTANCE=PASS')
  console.log('STORAGE_MAIL_REMOTE_PORT_ACCEPTANCE=PASS')
}finally{
  if(api)await api.drain()
  if(previous===undefined)delete process.env.ZOESTORAGE_INTERNAL_URL;else process.env.ZOESTORAGE_INTERNAL_URL=previous
  await Promise.all(pools.map(pool=>pool.end()));await admin.end()
}
