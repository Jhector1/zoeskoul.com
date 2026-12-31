// Run only on the disposable restored cluster. No provider client.
import {Pool} from 'pg'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {randomBytes,randomUUID,createHash} from 'node:crypto'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {gateway} from './src/http'
import {dispatched,retirementAuthority} from './src/retirementAuthority'
import {retireObject} from '@zoeskoul/storage-client/client'
import {retirementKey} from '@zoeskoul/storage-client/protocol'
import {publicationKey} from '@zoeskoul/storage-core/keys'
import {publicationOperationKey} from '@zoeskoul/storage-core/publicationIdentity'
const root=process.env.STORAGE_FIXTURE_ROOT
assert(root&&root.startsWith(resolve('.cache')+'/rehearse.')&&/\/rehearse\.[A-Za-z0-9]{8}$/.test(root))
const connection={host:'127.0.0.1',port:58438,database:'storage_retire'}
const hash=(s:string)=>createHash('sha256').update(s).digest('hex')
const random=()=>randomBytes(32).toString('hex')
const scope={ownerId:'owner',buildProjectId:'site'}
const request={action:'cancel' as const,...scope,assetId:'asset_'+'b'.repeat(32),sha256:hash('fixture'),writeId:'c'.repeat(32),uploadId:'fixture',byteLength:7}
const key=retirementKey(request)
const abandoned=publicationKey('owner','site',2,'d'.repeat(64),hash('late'))
if(process.send){
 const db=new Pool({...connection,user:'zoestorage_runtime'})
 await dispatched(db,abandoned,'publication',async()=>{
  process.send!('dispatched')
  await new Promise(()=>{})
 })
}else{
 const admin=new Pool({...connection,user:'storage_test'})
 assert.equal((await admin.query('SHOW data_directory')).rows[0].data_directory,root+'/db')
 const password=random()
 await admin.query("ALTER ROLE zoestorage_runtime PASSWORD '"+password+"'")
 const db=new Pool({...connection,user:'zoestorage_runtime',password})
 const keys={build:random(),ai:random()}
 process.env.ZOESTORAGE_BUILD_SECRET=keys.build
 const removed:string[]=[]
 const deleting=Promise.withResolvers<void>(),finishDelete=Promise.withResolvers<void>()
 let attempts=0
 let deletes=0,abortCount=0,available=true,uncertain=true,orphan=true
 const refuse=async()=>{throw Error('unexpected')}
 const retirement=retirementAuthority(db,{
  multipart:{async abort(i){assert.equal(i.key,key);abortCount++},async isUploadAbsent(){return true},
    async recoverStartedUpload(){return null},async committedIdentity(){return available?'matching':'absent'}},
  async removeNative(k){
    assert.equal(k,key);deletes++;available=false
    if(uncertain){uncertain=false;throw Error('lost DELETE response')}
  },
  async removeThumbnail(k){
    if(++attempts===1){deleting.resolve();await finishDelete.promise}
    // A second DELETE can arrive first. Both touch only the same tombstoned key.
    if(!removed.includes(k))removed.push(k)
  },removeVariant:refuse,media:{stat:refuse},
  publication:{async stat(){return orphan?4n:null},async remove(){orphan=false}}
 })
 const api=gateway(db,keys,{verify:refuse,image:refuse},undefined,undefined,undefined,undefined,undefined,retirement)
 await new Promise<void>(resolve=>api.server.listen(0,'127.0.0.1',resolve))
 const address=api.server.address()
 assert(address&&typeof address==='object')
 process.env.ZOESTORAGE_INTERNAL_URL='http://127.0.0.1:'+address.port
 try{
  await assert.rejects(db.query('DELETE FROM "ZoeStorageMutation" WHERE FALSE'))
  await assert.rejects(db.query('SELECT * FROM "ZoeStorageOrphanReview"'))
  await assert.rejects(retireObject(request))
  const wait=Promise.withResolvers<void>(),started=Promise.withResolvers<void>()
  const late=dispatched(db,key,'complete',async()=>{started.resolve();await wait.promise})
  await started.promise
  await admin.query(`UPDATE "BuildMediaMultipartUpload" SET phase='canceling' WHERE "assetId"=$1`,[request.assetId])
  await assert.rejects(retireObject(request))
  assert.equal(abortCount,0)
  wait.resolve();await late
  await assert.rejects(retireObject({...request,ownerId:'other'}))
  await assert.rejects(retireObject({...request,action:'purge'}))
  await assert.rejects(retireObject({...request,writeId:'d'.repeat(32)}))
  await assert.rejects(retireObject(request))
  assert.equal(deletes,1)
  await assert.rejects(dispatched(db,key,'complete',async()=>true))
  await retireObject(request)
  await retireObject(request)
  assert.equal(deletes,1)
  assert.equal((await admin.query('SELECT state FROM "PlatformResourceReservation" WHERE "operationKey"=$1',['media-upload:'+request.assetId])).rows[0].state,'reserved')
  const child=fork(new URL(import.meta.url),[],{env:{...process.env,PGPASSWORD:password,DATABASE_URL:'',ZOE_FRESH_POSTGRES_ADMIN_URL:''}})
  try{
    assert.equal((await once(child,'message',{signal:AbortSignal.timeout(30000)}))[0],'dispatched')
  }finally{const done=once(child,'exit');child.kill('SIGKILL');await done}
  const restart=new Pool({...connection,user:'zoestorage_runtime',password})
  try{
    assert.equal((await restart.query("SELECT public.zoestorage_dispatch($1,'retire',$2) AS ok",[abandoned,randomUUID()])).rows[0].ok,false)
  }finally{await restart.end()}
  const key2=publicationKey('owner','site',1,'f'.repeat(64),hash('test'))
  const reviewId=randomUUID(),operation=publicationOperationKey(key2)
  const review={...scope,action:'orphan' as const,reviewId,key:key2}
  await dispatched(db,key2,'publication',async()=>{})
  await assert.rejects(retireObject(review))
  await admin.query(`INSERT INTO "PlatformResourceReservation"("userId",resource,"operationKey","maximumUnits",state,"finishedAt")
    VALUES('owner','build_managed_binary_bytes',$1,4,'released',now())`,[operation])
  await admin.query(`INSERT INTO "ZoeStorageOrphanReview"(id,"ownerId","buildProjectId","objectKey","operationKey","byteLength","eligibleAt","reviewSha256")
    VALUES($1,'owner','site',$2,$3,4,now(),$4)`,[reviewId,key2,operation,hash('synthetic-only')])
  await admin.query(`INSERT INTO "BuildArtifact"(id,"buildProjectId","sourceVersion",kind,"outputPath",provider,"artifactHash","fileCount","totalBytes")
   VALUES('pinned','site',1,'node-server-bundle-v1',$1,'zoebuild-hosted-runtime-v1',$2,1,4)`,[key2,'f'.repeat(64)])
  await assert.rejects(retireObject(review))
  assert(orphan)
  await admin.query(`DELETE FROM "BuildArtifact" WHERE id='pinned'`)
  await retireObject(review)
  assert.equal(orphan,false)
  await assert.rejects(dispatched(db,key2,'publication',async()=>true))
  const thumb={ownerId:'other',buildProjectId:'unrelated',action:'thumbnail' as const,operationId:randomUUID(),sourceVersion:1}
  await assert.rejects(retireObject(thumb))
  const provider='zoebuild-project-deletion-v1',id='project-delete:'+hash('unrelated')
  const meta={kind:provider,ownerId:'other',buildProjectId:'unrelated',operationId:thumb.operationId,
    expectedTitle:'Other',sourceVersion:1,thumbnailNextVersion:1}
  await admin.query(`INSERT INTO "BuildRun"(id,"buildProjectId",operation,status,"sourceVersion",provider,meta,"updatedAt")
    VALUES ($1,'unrelated','cleanup','running',1,$2,$3,now())`,[id,provider,meta])
  await assert.rejects(retireObject(thumb))
  await admin.query(`UPDATE "CodeProject" SET "archivedAt"=now() WHERE id='other-code'`)
  await admin.query(`UPDATE "BuildProject" SET status='archived' WHERE id='unrelated'`)
  await assert.rejects(retireObject({...thumb,sourceVersion:2}))
  await assert.rejects(retireObject({...thumb,operationId:randomUUID()}))
  assert.equal(removed.length,0)
  const firstDelete=retireObject(thumb)
  try{
    await Promise.race([deleting.promise,firstDelete.then(()=>assert.fail('early deletion'))])
    await assert.rejects(dispatched(db,retirementKey(thumb),'thumbnail',async()=>true))
    await retireObject(thumb)
    assert.equal(attempts,2)
  }finally{finishDelete.resolve();await firstDelete}
  assert.deepEqual(removed,[retirementKey(thumb)])
  await admin.query(`UPDATE "BuildRun" SET meta=$2 WHERE id=$1`,[id,{...meta,thumbnailNextVersion:2}])
  await assert.rejects(retireObject(thumb))
  await assert.rejects(dispatched(db,retirementKey(thumb),'thumbnail',async()=>true))
  assert.equal(removed.length,1)
  assert.equal((await admin.query(`SELECT "usedUnits" FROM "PlatformResourceAccount"
    WHERE "userId"='owner' AND resource='build_managed_binary_bytes'`)).rows[0].usedUnits,'103')
  console.log('STORAGE_PROJECT_DELETION_CONCURRENT_CURSOR_CONSERVATION_PASS')
  console.log('STORAGE_RETIREMENT_KILL_DELAYED_WRITE_LOST_DELETE_PIN_REPLAY_PASS')
 }finally{await api.drain();await db.end();await admin.end()}
}
