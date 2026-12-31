import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import type {AddressInfo} from 'node:net'
import type {Pool} from 'pg'
import {it} from 'vitest'
import {createMailObjectIdentity,MAIL_PAYLOAD_LIMITS} from '@zoeskoul/storage-core/mailIdentity'
import {mailGrantHeader,mailRoutes,putMailObject,readMailObject,remoteMailInventory,type MailOperation} from '@zoeskoul/storage-client/mail'
import {gateway} from './http'
import {mailAuthority} from './mailAuthority'

const body=Buffer.from('private fixture')
const scope={tenantId:'tenant-a',kind:'message' as const,maxBytes:MAIL_PAYLOAD_LIMITS.message}
const namespace='a'.repeat(32)+'/zoemail-r2-test'
async function fixture(enabled=true){
  const ref=await createMailObjectIdentity(scope).referenceFor(body)
  const grants=new Map<string,{operation:MailOperation;claimed:boolean}>()
  let live=true,claimCount=0,reads=0,writes=0,corrupt=false,wrongNamespace=false
  let afterIO=()=>{}
  let listing=[{key:ref.objectKey,bytes:ref.byteLength}]
  const db={async query(sql:string,args?:string[]){
    if(sql.includes('mail_storage_claim(')&&args){
      const grant=grants.get(args[0])
      if(!live||!grant||grant.claimed||grant.operation!==args[1])return {rowCount:0,rows:[]}
      grant.claimed=true;claimCount++
      return {rowCount:1,rows:[{...(grant.operation==='inventory'?{objectKey:'',sha256:'',byteLength:0}:ref),tenantId:scope.tenantId,kind:scope.kind,namespace:wrongNamespace?'other/zoemail-r2':namespace}]}
    }
    if(sql.includes('mail_storage_check(')&&args)return {rowCount:1,rows:[{allowed:live}]}
    return {rowCount:1,rows:[]}
  }} as unknown as Pool
  const mail=mailAuthority(db,namespace,s=>{
    assert.equal(s.tenantId,scope.tenantId);assert.equal(s.kind,scope.kind)
    return {
      async inventory(){afterIO();return listing},
      async readVerified(r){assert.deepEqual(r,ref);reads++;afterIO();return corrupt?Buffer.alloc(body.length):body},
      async putVerified(r,b){assert.deepEqual(r,ref);assert.deepEqual(Buffer.from(b),body);writes++;afterIO();return 'created' as const}
    }
  })
  const api=gateway(db,{build:'a'.repeat(64),ai:'b'.repeat(64)}, {
    async image(){return Buffer.from('image')},async verify(){return {sha256:'c'.repeat(64),byteLength:1}}
  },enabled?mail:undefined)
  api.server.listen(0,'127.0.0.1')
  await once(api.server,'listening')
  const previous=process.env.ZOESTORAGE_INTERNAL_URL
  const base='http://127.0.0.1:'+(api.server.address() as AddressInfo).port
  process.env.ZOESTORAGE_INTERNAL_URL=base
  function issue(operation:MailOperation){const token=randomUUID();grants.set(token,{operation,claimed:false});return token}
  function post(operation:MailOperation,token:string,bytes=Buffer.alloc(0)){
    return fetch(base+mailRoutes[operation],{method:'POST',headers:{'content-type':'application/octet-stream',[mailGrantHeader]:token},body:bytes})
  }
  return {ref,issue,post,base,setListing:(v:typeof listing)=>{listing=v},counts:()=>[claimCount,reads,writes],revoke:()=>{live=false},
    corrupt:()=>{corrupt=true},wrongNamespace:()=>{wrongNamespace=true},afterIO:(fn:()=>void)=>{afterIO=fn},
    async close(){if(previous===undefined)delete process.env.ZOESTORAGE_INTERNAL_URL;else process.env.ZOESTORAGE_INTERNAL_URL=previous;await api.drain()}}
}
it('transfers exact immutable bytes with operation-bound single-use grants',async()=>{
  const f=await fixture()
  try{
    assert.equal((await fetch(f.base+'/ready')).status,204)
    const write=f.issue('put')
    assert.equal(await putMailObject(write,'message',f.ref,body),'created')
    await assert.rejects(putMailObject(write,'message',f.ref,body))
    const read=f.issue('read')
    assert.deepEqual(await readMailObject(read,'message',f.ref),body)
    await assert.rejects(readMailObject(read,'message',f.ref))
    assert.deepEqual(f.counts(),[2,1,1])
  }finally{await f.close()}
})
it('denies bad grants, wrong operation, wrong namespace and mismatched bytes before object I/O',async()=>{
  const f=await fixture()
  try{
    assert.equal((await f.post('read',randomUUID())).status,403)
    assert.equal((await f.post('read',f.issue('put'))).status,403)
    assert.equal((await f.post('put',f.issue('put'),Buffer.from('short'))).status,403)
    assert.equal((await f.post('put',f.issue('put'),Buffer.alloc(body.length))).status,403)
    f.wrongNamespace()
    assert.equal((await f.post('read',f.issue('read'))).status,403)
    assert.deepEqual(f.counts().slice(1),[0,0])
  }finally{await f.close()}
})
it('rejects corrupt reads and refuses a result after tenant revocation during I/O',async()=>{
  const f=await fixture()
  try{
    f.corrupt()
    await assert.rejects(readMailObject(f.issue('read'),'message',f.ref))
    f.afterIO(f.revoke)
    await assert.rejects(putMailObject(f.issue('put'),'message',f.ref,body))
    await assert.rejects(readMailObject(f.issue('read'),'message',f.ref))
    assert.deepEqual(f.counts(),[2,1,1])
  }finally{await f.close()}
})
it('leaves Mail routes disabled until explicitly configured',async()=>{
  const f=await fixture(false)
  try{
    assert.equal((await f.post('read',f.issue('read'))).status,404)
    assert.deepEqual(f.counts(),[0,0,0])
  }finally{await f.close()}
})

it('lists only exact tenant keys and audits bytes without returning pending contents',async()=>{
  const f=await fixture()
  try{
    const token=f.issue('inventory')
    const remote=remoteMailInventory(scope.tenantId,namespace,async()=>token,async()=>f.issue('audit'))
    assert.deepEqual(await remote.inventory(),[{key:f.ref.objectKey,bytes:f.ref.byteLength}])
    await assert.rejects(remote.inventory())
    const audit=f.issue('audit')
    assert.equal((await f.post('read',audit)).status,403)
    const r=await f.post('audit',audit)
    assert.equal(r.status,204);assert.equal(r.headers.get('x-storage-digest'),f.ref.sha256);assert.equal(await r.text(),'')
    assert.equal((await f.post('audit',audit)).status,403)
    await remote.verify('message',f.ref)
  }finally{await f.close()}
})
it('rejects incomplete or foreign inventory evidence and revocation during listing',async()=>{
  const f=await fixture()
  try{
    const foreign=await createMailObjectIdentity({...scope,tenantId:'tenant-b'}).referenceFor(body)
    const own={key:f.ref.objectKey,bytes:f.ref.byteLength}
    f.setListing([{key:foreign.objectKey,bytes:body.length}])
    assert.equal((await f.post('inventory',f.issue('inventory'))).status,403)
    f.setListing([own,own]);assert.equal((await f.post('inventory',f.issue('inventory'))).status,403)
    f.setListing(Array.from({length:129},()=>own));assert.equal((await f.post('inventory',f.issue('inventory'))).status,403)
    f.setListing([own]);f.afterIO(f.revoke)
    assert.equal((await f.post('inventory',f.issue('inventory'))).status,403)
  }finally{await f.close()}
})
