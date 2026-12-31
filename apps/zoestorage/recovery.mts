// Only the disposable cluster created by scripts/zoestorage/rehearse.sh.
import assert from 'node:assert/strict'
import {randomBytes,randomUUID,createHash} from 'node:crypto'
import {fork,type ChildProcess} from 'node:child_process'
import {once} from 'node:events'
import {resolve} from 'node:path'
import {Pool} from 'pg'
import {imageGrant,headers,secret,routes} from '@zoeskoul/storage-client/protocol'
import {remotePublicationStore,readThumbnail,writeThumbnail,readImage,readCatalogObject,verifyOriginal,remoteOriginalInspection,remoteOriginalDelivery,completeOriginal,startOriginal,uploadOriginalPart} from '@zoeskoul/storage-client/client'
import {gateway} from './src/http'
import {authority} from './src/authority'
import {originalWrites} from './src/originalWrites'
import {thumbnailAuthority} from './src/thumbnailAuthority'
import {publicationAuthority} from './src/publicationAuthority'
import {publicationKey} from '@zoeskoul/storage-core/keys'
import {publicationOperationKey} from '@zoeskoul/storage-core/publicationIdentity'
import {thumbnailKey,thumbnailJournalId} from '@zoeskoul/storage-core/projectThumbnailIdentity'

const root=process.env.STORAGE_FIXTURE_ROOT
assert(root&&root.startsWith(resolve('.cache')+'/rehearse.')&&/\/rehearse\.[A-Za-z0-9]{8}$/.test(root))
const db=new Pool({host:'127.0.0.1',port:58438,database:'storage_upgrade',user:process.send?'zoestorage_runtime':'storage_test'})
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==','base64')
const sha=(b:string|Buffer)=>createHash('sha256').update(b).digest('hex')
const scope={ownerId:'owner',buildProjectId:'site'}
const jpeg=Buffer.from([255,216,255,192,0,11,8,2,208,5,0,1,1,17,0,255,218,0,8,1,1,0,0,63,0,1,255,217])
const publicationBytes=Buffer.from('{"fixture":"hosted bundle"}')
const publicationScope={...scope,sourceVersion:2,operationId:'fixture-publication'}
const publicationArtifact='e'.repeat(64),publicationDigest=sha(publicationBytes)
const publicationObject=publicationKey(scope.ownerId,scope.buildProjectId,2,publicationArtifact,publicationDigest)
const v={...scope,assetId:'asset_'+'b'.repeat(32),writeId:'c'.repeat(32),sha256:sha('fixture'),byteLength:7}

if(process.send){
  const keys={ai:secret('ai'),build:secret('build')}
  await assert.rejects(db.query('SELECT * FROM "MailPrivateObject"'))
  await assert.rejects(db.query('SELECT * FROM "BuildMediaAsset"'))
  await assert.rejects(db.query('UPDATE "PlatformResourceAccount" SET "usedUnits"=0 WHERE FALSE'))
  const service=authority(db,{
    images:{async read(){return png}},
    variants:{async read(){return Buffer.from("v".repeat(24))}},
    originals:{
      async complete(){throw Error('unexpected completion of existing object')},
      async committedIdentity(){return process.argv[2]==='missing'?'absent':'matching'},
      async readRange({start,end}){
        if(process.argv[2]==='timeout')throw new DOMException('Timeout','TimeoutError')
        if(process.argv[2]==='revoke'){
          process.send!('reading')
          await once(process,'message')
        }
        if(process.argv[2]==='hold'){
          process.send!('reading')
          await new Promise(()=>{})
        }
        return Buffer.from(process.argv[2]==='corrupt'?'corrupt':'fixture').subarray(start,end+1)
      }
    }
  },keys.build)
  const writes=originalWrites(db,{
    async begin(){if(process.argv[2]!=='write-begin')throw Error('unexpected new dispatch');throw Error('lost begin response')},
    async recoverStartedUpload(id){return process.argv[2]==='write-recover'?{...id,uploadId:'fixture'}:null},
    async putPart(id,n,bytes){assert.equal(id.uploadId,'fixture');assert.equal(n,1);assert.deepEqual(Buffer.from(bytes),Buffer.from('fixture'));return {partNumber:n,byteLength:bytes.length,etag:'"'+'d'.repeat(32)+'"'}}
  })
  await assert.rejects(db.query('SELECT * FROM "BuildRun"'))
  let thumbnail:Uint8Array|null=null
  let publication:Uint8Array|undefined=process.argv[2]==='publication-retained'?publicationBytes:undefined
  const publicationPort=publicationAuthority(db,{
    async *readChunks(key){assert.equal(key,publicationObject);assert(publication);yield publication},
    async putStreamIfAbsent(input){
      assert.equal(input.key,publicationObject)
      if(publication)return 'already-exists'
      const chunks:Uint8Array[]=[];for await(const chunk of input.chunks)chunks.push(chunk)
      publication=Buffer.concat(chunks);assert.deepEqual(publication,publicationBytes)
      if(process.argv[2]==='publication-lost')throw Error('lost publication response')
      return 'created'
    }
  })
  const api=gateway(db,keys,service,undefined,writes,thumbnailAuthority(db,{
    async read(){return thumbnail},
    async putIfAbsent(input){if(thumbnail)return 'already-exists';thumbnail=Buffer.from(input.bytes);return 'created'},
    async replace(input){thumbnail=Buffer.from(input.bytes);if(process.argv[2]==='thumbnail-lost')throw Error('lost response')}
  }),publicationPort)
  api.server.listen(0,'127.0.0.1',()=>process.send!(api.server.address()))
  process.on('SIGTERM',async()=>{await api.drain();await db.end();process.disconnect()})
}else{
  assert.equal((await db.query('SHOW data_directory')).rows[0].data_directory,root+'/db')
  const password=randomBytes(32).toString('hex')
  await db.query("ALTER ROLE zoestorage_runtime PASSWORD '"+password+"'")
  await db.query('UPDATE "BuildMediaGenerationJob" SET "createdAt"=now() WHERE id=$1',['historic-job'])
  process.env.ZOESTORAGE_AI_SECRET=randomBytes(32).toString('hex')
  process.env.ZOESTORAGE_BUILD_SECRET=randomBytes(32).toString('hex')
  let child:ChildProcess|undefined
  async function boot(mode:string){
    child=fork(new URL(import.meta.url),[mode],{env:{...process.env,DATABASE_URL:'',ZOE_FRESH_POSTGRES_ADMIN_URL:'',PGPASSWORD:password}})
    const [{port}]=await once(child,'message',{signal:AbortSignal.timeout(30000)})
    process.env.ZOESTORAGE_INTERNAL_URL='http://127.0.0.1:'+port
    assert.equal((await fetch(process.env.ZOESTORAGE_INTERNAL_URL+'/ready')).status,204)
    return child
  }
  async function stop(signal:NodeJS.Signals='SIGTERM'){
    if(!child||child.exitCode!==null||child.signalCode!==null)return
    const done=once(child,'exit')
    child.kill(signal)
    await done
  }
  try{
    const worker=await boot('hold')
    const body=JSON.stringify(v)
    const h=headers('build',secret('build'),body)
    const post=()=>fetch(process.env.ZOESTORAGE_INTERNAL_URL+routes.build,{method:'POST',headers:h,body})
    const reading=once(worker,'message',{signal:AbortSignal.timeout(15000)})
    const lost=post().catch(()=>null)
    assert.equal((await reading)[0],'reading')
    await stop('SIGKILL')
    assert.equal(await lost,null)
    await boot('corrupt')
    assert.equal((await post()).status,403)
    await assert.rejects(verifyOriginal(v))
    await stop()
    for(const mode of ['missing','timeout']){
      await boot(mode)
      await assert.rejects(verifyOriginal(v))
      await stop()
    }
    const inFlight=await boot('revoke')
    const fetchStarted=once(inFlight,'message',{signal:AbortSignal.timeout(15000)})
    const pending=assert.rejects(verifyOriginal(v))
    assert.equal((await fetchStarted)[0],'reading')
    await db.query('UPDATE "CodeProject" SET "archivedAt"=now() WHERE id=$1',['code'])
    inFlight.send('resume')
    await pending
    await db.query('UPDATE "CodeProject" SET "archivedAt"=NULL WHERE id=$1',['code'])
    await stop()
    await boot('ok')
    await Promise.all([verifyOriginal(v),verifyOriginal(v)])
    await assert.rejects(verifyOriginal({...v,ownerId:'other'}))
    await assert.rejects(verifyOriginal({...v,writeId:'d'.repeat(32)}))
    const grant=imageGrant({...scope,assetId:'asset_'+'a'.repeat(32),mimeType:'image/png',
      byteLength:png.length,sha256:sha(png),jobId:'historic-job'})
    assert.deepEqual(await readImage(grant),png)
    for(const [name,run] of Object.entries({signedImage:()=>readImage(grant),signedVerify:()=>verifyOriginal(v)})){
      const times:number[]=[]
      for(let i=-10;i<100;i++){
        const start=performance.now()
        await run()
        if(i>=0)times.push(performance.now()-start)
      }
      times.sort((a,b)=>a-b)
      console.log('LOCAL_HTTP_MS',name,...[49,94,98].map(i=>times[i].toFixed(3)))
    }
    await assert.rejects(readImage({...grant,image:{...grant.image,assetId:v.assetId}}))
    await db.query('UPDATE "CodeProject" SET "archivedAt"=now() WHERE id=$1',['code'])
    await assert.rejects(readImage(grant))
    await assert.rejects(verifyOriginal(v))
    await db.query('UPDATE "CodeProject" SET "archivedAt"=NULL WHERE id=$1',['code'])
    assert.deepEqual((await db.query('SELECT state,"maximumUnits","settledUnits" FROM "PlatformResourceReservation"')).rows,
      [{state:'reserved',maximumUnits:'7',settledUnits:'0'}])
    console.log('RESTRICTED_ROLE_PROCESS_KILL_REPLAY_CORRUPTION_REVOCATION_PASS')
    const input={...v,uploadId:'fixture'}
    const identity={key:`project-media/owner/site/${v.assetId}/${v.sha256}`,writeId:v.writeId,uploadId:input.uploadId,byteLength:v.byteLength}
    const remote=remoteOriginalInspection(input)
    const range={...identity,start:1,end:3}
    await assert.rejects(remote.readRange(range)) // completing is not inspection authority
    await db.query('UPDATE "BuildMediaAsset" SET "displayName"=$2 WHERE id=$1',[v.assetId,'fixture.pdf'])
    await completeOriginal(input) // existing matching object, exact journal receipts
    await assert.rejects(completeOriginal({...input,uploadId:'foreign'}))
    await db.query('UPDATE "BuildMediaMultipartPart" SET etag=NULL WHERE "assetId"=$1',[v.assetId])
    try{await assert.rejects(completeOriginal(input))}finally{
      await db.query('UPDATE "BuildMediaMultipartPart" SET etag=$2 WHERE "assetId"=$1',[v.assetId,'"'+'d'.repeat(32)+'"'])
    }
    console.log('STORAGE_BUILD_ORIGINAL_COMPLETION_ACCEPTANCE=PASS')
    await db.query('UPDATE "BuildMediaMultipartUpload" SET phase=$2 WHERE "assetId"=$1',[v.assetId,'verified'])
    try{
      assert.equal(await remote.committedIdentity(identity),'matching')
      assert.deepEqual(await remote.readRange(range),Buffer.from('ixt'))
      await assert.rejects(remote.readRange({...range,end:7}))
      await assert.rejects(remoteOriginalInspection({...input,uploadId:'foreign'}).readRange(range))
      const other=remoteOriginalInspection({...input,ownerId:'other'})
      await assert.rejects(other.readRange({...range,key:identity.key.replace('/owner/','/other/')}))
      await assert.rejects(verifyOriginal(v)) // completing authority remains separate
      await db.query('UPDATE "CodeProject" SET "archivedAt"=now() WHERE id=$1',['code'])
      await assert.rejects(remote.readRange(range))
      await db.query('UPDATE "CodeProject" SET "archivedAt"=NULL WHERE id=$1',['code'])
      await stop()
      const inspectionWorker=await boot('revoke')
      const reading=once(inspectionWorker,'message',{signal:AbortSignal.timeout(15000)})
      const pending=assert.rejects(remote.readRange(range))
      assert.equal((await reading)[0],'reading')
      await db.query('UPDATE "CodeProject" SET "archivedAt"=now() WHERE id=$1',['code'])
      inspectionWorker.send('resume')
      await pending
      await stop()
    }finally{
      await db.query('UPDATE "CodeProject" SET "archivedAt"=NULL WHERE id=$1',['code'])
      await db.query('UPDATE "BuildMediaMultipartUpload" SET phase=$2 WHERE "assetId"=$1',[v.assetId,'completing'])
      await db.query('UPDATE "BuildMediaAsset" SET "displayName"=NULL WHERE id=$1',[v.assetId])
    }
    assert.deepEqual((await db.query('SELECT state,"maximumUnits","settledUnits" FROM "PlatformResourceReservation"')).rows,
      [{state:'reserved',maximumUnits:'7',settledUnits:'0'}])
    console.log('STORAGE_BUILD_ORIGINAL_INSPECTION_ACCEPTANCE=PASS')
    // Ready delivery must not grant inspection/write authority to pending or
    // purging assets. Retained Trash downloads preserve the owner-only path.
    await boot('ok')
    const delivery=remoteOriginalDelivery(input)
    const holdKey='media-upload:'+v.assetId
    await assert.rejects(delivery.readRange(range))
    try{
      await db.query(`UPDATE "BuildMediaAsset" SET state='ready' WHERE id=$1`,[v.assetId])
      await db.query(`UPDATE "BuildMediaMultipartUpload" SET phase='ready' WHERE "assetId"=$1`,[v.assetId])
      await assert.rejects(delivery.committedIdentity(identity)) // reserved is not settled
      await db.query(`UPDATE "PlatformResourceReservation" SET state='settled',"settledUnits"=7,"finishedAt"=now() WHERE "operationKey"=$1`,[holdKey])
      await db.query(`UPDATE "PlatformResourceAccount" SET "usedUnits"=110 WHERE "userId"='owner' AND resource='build_managed_binary_bytes'`)
      assert.equal(await delivery.committedIdentity(identity),'matching')
      assert.deepEqual(await delivery.readRange(range),Buffer.from('ixt'))
      await db.query(`UPDATE "BuildMediaAsset" SET "trashedAt"=now() WHERE id=$1`,[v.assetId])
      assert.deepEqual(await delivery.readRange(range),Buffer.from('ixt'))
      await assert.rejects(remote.readRange(range)) // inspection remains stricter
      await assert.rejects(remoteOriginalDelivery({...input,uploadId:'foreign'}).readRange(range))
      await db.query(`UPDATE "BuildMediaAsset" SET state='purging' WHERE id=$1`,[v.assetId])
      await assert.rejects(delivery.readRange(range))
      await db.query(`UPDATE "BuildMediaAsset" SET state='ready' WHERE id=$1`,[v.assetId])
      await db.query(`UPDATE "CodeProject" SET "archivedAt"=now() WHERE id='code'`)
      await assert.rejects(delivery.readRange(range))
      console.log('STORAGE_BUILD_ORIGINAL_DELIVERY_ACCEPTANCE=PASS')
    }finally{
      await stop()
      await db.query(`UPDATE "CodeProject" SET "archivedAt"=NULL WHERE id='code'`)
      await db.query(`UPDATE "BuildMediaAsset" SET state='pending',"trashedAt"=NULL WHERE id=$1`,[v.assetId])
      await db.query(`UPDATE "BuildMediaMultipartUpload" SET phase='completing' WHERE "assetId"=$1`,[v.assetId])
      await db.query(`UPDATE "PlatformResourceReservation" SET state='reserved',"settledUnits"=0,"finishedAt"=NULL WHERE "operationKey"=$1`,[holdKey])
      await db.query(`UPDATE "PlatformResourceAccount" SET "usedUnits"=103 WHERE "userId"='owner' AND resource='build_managed_binary_bytes'`)
    }

    // Start with a separately authorized starting journal, simulate a lost
    // external response, kill the process, then recover with a fresh nonce.
    await db.query('UPDATE "BuildMediaAsset" SET "displayName"=$2 WHERE id=$1',[v.assetId,'fixture.pdf'])
    await db.query('DELETE FROM "BuildMediaMultipartPart" WHERE "assetId"=$1',[v.assetId])
    await db.query(`UPDATE "BuildMediaMultipartUpload" SET phase='starting',"uploadId"=NULL WHERE "assetId"=$1`,[v.assetId])
    try{
      await boot('write-begin')
      await assert.rejects(startOriginal({...v,ownerId:'foreign',operation:'begin'}))
      assert.equal((await db.query('SELECT count(*)::int AS n FROM "ZoeStorageOriginalDispatch"')).rows[0].n,0)
      await assert.rejects(startOriginal({...v,operation:'begin'}))
      assert.equal((await db.query('SELECT count(*)::int AS n FROM "ZoeStorageOriginalDispatch"')).rows[0].n,1)
      await stop('SIGKILL');await boot('write-recover')
      const recovered=await startOriginal({...v,operation:'begin'})
      assert.deepEqual(recovered,identity)
      await db.query(`UPDATE "BuildMediaMultipartUpload" SET phase='uploading',"uploadId"=$2 WHERE "assetId"=$1`,[v.assetId,'fixture'])
      const part={...input,partNumber:1,partBytes:7,partDigest:v.sha256}
      await assert.rejects(uploadOriginalPart(part,Buffer.from('fixture')))
      await db.query('INSERT INTO "BuildMediaMultipartPart" ("assetId","partNumber","byteLength",sha256) VALUES ($1,1,7,$2)',[v.assetId,v.sha256])
      await assert.rejects(uploadOriginalPart({...part,uploadId:'foreign'},Buffer.from('fixture')))
      assert.deepEqual(await uploadOriginalPart(part,Buffer.from('fixture')),{partNumber:1,byteLength:7,etag:'"'+'d'.repeat(32)+'"'})
      await db.query('UPDATE "CodeProject" SET "archivedAt"=now() WHERE id=$1',['code'])
      await assert.rejects(uploadOriginalPart(part,Buffer.from('fixture')))
      console.log('STORAGE_BUILD_ORIGINAL_WRITES_ACCEPTANCE=PASS')
    }finally{
      await stop()
      await db.query('UPDATE "CodeProject" SET "archivedAt"=NULL WHERE id=$1',['code'])
      await db.query(`UPDATE "BuildMediaMultipartUpload" SET phase='completing',"uploadId"=$2 WHERE "assetId"=$1`,[v.assetId,'fixture'])
      await db.query('INSERT INTO "BuildMediaMultipartPart" ("assetId","partNumber","byteLength",sha256,etag) VALUES ($1,1,7,$2,$3) ON CONFLICT ("assetId","partNumber") DO UPDATE SET etag=excluded.etag',[v.assetId,v.sha256,'"'+'d'.repeat(32)+'"'])
      await db.query('UPDATE "BuildMediaAsset" SET "displayName"=NULL WHERE id=$1',[v.assetId])
    }
    // Exact ready catalog reads use the same restricted role and real HTTP.
    await boot('ok')
    const assetId='asset_'+'a'.repeat(32)
    const originalKey='project-media/owner/site/'+assetId+'/'+sha(png)
    const variantKey='project-media-variants/owner/site/'+assetId+'/'+sha(png)+'/image-thumb-v1/'+sha('v'.repeat(24))
    const original={...scope,kind:'original' as const,key:originalKey}
    const variant={...scope,kind:'variant' as const,key:variantKey}
    try{
      assert.deepEqual(await readCatalogObject(original),png)
      assert.deepEqual(await readCatalogObject(variant),Buffer.from('v'.repeat(24)))
      await assert.rejects(readCatalogObject({...variant,ownerId:'foreign'}))
      await assert.rejects(readCatalogObject({...variant,kind:'original'}))
      await assert.rejects(readCatalogObject({...original,key:'project-media/owner/site/'+v.assetId+'/'+v.sha256}))
      await db.query('UPDATE "BuildMediaAsset" SET "trashedAt"=now() WHERE id=$1',[assetId])
      assert.deepEqual(await readCatalogObject(original),png)
      await db.query('UPDATE "CodeProject" SET "archivedAt"=now() WHERE id=$1',['code'])
      await assert.rejects(readCatalogObject(original))
      await assert.rejects(readCatalogObject(variant))
      console.log('STORAGE_BUILD_CATALOG_READ_ACCEPTANCE=PASS')
    }finally{
      await db.query('UPDATE "CodeProject" SET "archivedAt"=NULL WHERE id=$1',['code'])
      await db.query('UPDATE "BuildMediaAsset" SET "trashedAt"=NULL WHERE id=$1',[assetId])
      await stop()
    }
    // Exact screenshot journal and durable dispatch evidence survive process restart.
    const thumb={...scope,currentVersion:2,sourceVersion:2}
    const objectKey=thumbnailKey({userId:scope.ownerId,buildProjectId:scope.buildProjectId,sourceVersion:2})
    const journalId=thumbnailJournalId(objectKey),kind='zoebuild-project-thumbnail-v1'
    const first={...thumb,operationId:randomUUID(),replace:false,sha256:sha(jpeg),byteLength:jpeg.length}
    const refresh={...first,operationId:randomUUID(),replace:true}
    const meta=(v:typeof first)=>JSON.stringify({kind,ownerId:v.ownerId,buildProjectId:v.buildProjectId,sourceVersion:v.sourceVersion,objectKey,sha256:v.sha256,replace:v.replace,operationId:v.operationId})
    await db.query('UPDATE "BuildProject" SET "stackId"=$1 WHERE id=$2',['tanstack-start-v1','site'])
    await db.query(`INSERT INTO "BuildRun" (id,"buildProjectId",operation,status,"sourceVersion",provider,meta,"updatedAt") VALUES ($1,'site','build','running',2,$2,$3::jsonb,now())`,[journalId,kind,meta(first)])
    try{
      await boot('thumbnail-lost')
      assert.equal(await readThumbnail(thumb),null)
      await assert.rejects(writeThumbnail({...first,replace:true},jpeg))
      await assert.rejects(writeThumbnail({...first,ownerId:'other'},jpeg))
      assert.equal(await writeThumbnail(first,jpeg),'created')
      assert.deepEqual(await readThumbnail(thumb),jpeg)
      await assert.rejects(writeThumbnail(first,jpeg))
      await db.query('UPDATE "BuildRun" SET meta=$1::jsonb WHERE id=$2',[meta(refresh),journalId])
      await assert.rejects(writeThumbnail(refresh,jpeg))
      await stop();await boot('ok')
      await assert.rejects(writeThumbnail(refresh,jpeg))
      assert.equal((await db.query('SELECT count(*)::int AS n FROM "ZoeStorageThumbnailDispatch"')).rows[0].n,2)
      await db.query('UPDATE "CodeProject" SET "archivedAt"=now() WHERE id=$1',['code'])
      await assert.rejects(readThumbnail(thumb))
      console.log('STORAGE_BUILD_THUMBNAIL_ACCEPTANCE=PASS')
    }finally{
      await stop()
      await db.query('UPDATE "CodeProject" SET "archivedAt"=NULL WHERE id=$1',['code'])
      await db.query('UPDATE "BuildProject" SET "stackId"=NULL WHERE id=$1',['site'])
      await db.query('DELETE FROM "BuildRun" WHERE id=$1',[journalId])
    }
    // Real restricted role and exact running publication command, followed by
    // the immutable retained release. No production storage or customer data.
    const commandId='hosted-command:'+sha('site'),provider='zoebuild-hosted-publication-command-v1'
    const metaPublication=JSON.stringify({kind:provider,ownerId:'owner',projectId:'site',sourceVersion:2,operationId:publicationScope.operationId,snapshotSha256:'a'.repeat(64),expectedGeneration:'0'})
    const operationKey=publicationOperationKey(publicationObject)
    const upload={key:publicationObject,byteLength:publicationBytes.length,sha256:publicationDigest,chunks:[publicationBytes]}
    await db.query('UPDATE "BuildProject" SET "stackId"=$1 WHERE id=$2',['tanstack-start-v1','site'])
    await db.query(`INSERT INTO "BuildRun" (id,"buildProjectId",operation,status,"sourceVersion",provider,summary,meta,"updatedAt")
      VALUES ($1,'site','deploy','running',2,$2,'Hosted publication phase: ARTIFACT_STORAGE',$3::jsonb,now())`,[commandId,provider,metaPublication])
    try{
      await boot('publication-lost')
      const port=remotePublicationStore(publicationScope)
      await assert.rejects(port.putChunksIfAbsent(upload)) // no reservation
      await db.query(`INSERT INTO "PlatformResourceReservation" ("userId",resource,"operationKey","maximumUnits") VALUES ('owner','build_managed_binary_bytes',$1,$2)`,[operationKey,publicationBytes.length])
      await assert.rejects(remotePublicationStore({...publicationScope,operationId:'foreign'}).putChunksIfAbsent(upload))
      await assert.rejects(port.putChunksIfAbsent(upload)) // committed bytes; acknowledgement lost
      await stop('SIGKILL');await boot('publication-retained')
      assert.equal(await port.putChunksIfAbsent(upload),'already-exists')
      assert.deepEqual(await port.read(publicationObject),publicationBytes)
      await db.query(`UPDATE "BuildRun" SET summary='Hosted publication phase: HOSTED_RUNTIME' WHERE id=$1`,[commandId])
      await assert.rejects(port.putChunksIfAbsent(upload))
      assert.deepEqual(await port.read(publicationObject),publicationBytes)
      await db.query(`UPDATE "BuildRun" SET status='failed',"completedAt"=now() WHERE id=$1`,[commandId])
      await assert.rejects(port.read(publicationObject))
      await db.query(`INSERT INTO "BuildArtifact" (id,"buildProjectId","sourceVersion",kind,"outputPath",provider,"artifactHash","fileCount","totalBytes")
        VALUES ('fixture-bundle','site',2,'node-server-bundle-v1',$1,'zoebuild-hosted-runtime-v1',$2,1,10)`,[publicationObject,publicationArtifact])
      await db.query(`INSERT INTO "BuildDeployment" (id,"buildProjectId","buildArtifactId","sourceVersion",kind,provider,"providerRef",status,"artifactHash","updatedAt")
        VALUES ('fixture-deployment','site','fixture-bundle',2,'tanstack-runtime-v1','zoebuild-hosted-runtime-v1',$1,'ready',$2,now())`,[publicationDigest,publicationArtifact])
      await db.query(`INSERT INTO "BuildHostedPublicationOperation" (id,"buildProjectId","requestedByOwnerId","expectedGeneration",action,"targetDeploymentId","targetSourceVersion","targetArtifactHash","targetObjectSha256")
        VALUES ($1,'site','owner',0,'publish','fixture-deployment',2,$2,$3)`,[publicationScope.operationId,publicationArtifact,publicationDigest])
      await db.query('DELETE FROM "PlatformResourceReservation" WHERE "userId"=$1 AND "operationKey"=$2',['owner',operationKey])
      assert.deepEqual(await port.read(publicationObject),publicationBytes)
      await assert.rejects(port.putChunksIfAbsent(upload))
      await db.query('UPDATE "CodeProject" SET "archivedAt"=now() WHERE id=$1',['code'])
      await assert.rejects(port.read(publicationObject))
      console.log('STORAGE_BUILD_PUBLICATION_ACCEPTANCE=PASS')
    }finally{
      await stop()
      await db.query('UPDATE "CodeProject" SET "archivedAt"=NULL WHERE id=$1',['code'])
      await db.query('DELETE FROM "BuildHostedPublicationOperation" WHERE id=$1',[publicationScope.operationId])
      await db.query('DELETE FROM "BuildDeployment" WHERE id=$1',['fixture-deployment'])
      await db.query('DELETE FROM "BuildArtifact" WHERE id=$1',['fixture-bundle'])
      await db.query('DELETE FROM "BuildRun" WHERE id=$1',[commandId])
      await db.query('DELETE FROM "PlatformResourceReservation" WHERE "userId"=$1 AND "operationKey"=$2',['owner',operationKey])
      await db.query('UPDATE "BuildProject" SET "stackId"=NULL WHERE id=$1',['site'])
    }
    assert.deepEqual((await db.query('SELECT state,"maximumUnits","settledUnits" FROM "PlatformResourceReservation"')).rows,
      [{state:'reserved',maximumUnits:'7',settledUnits:'0'}])
  }finally{await stop();await db.end()}
}
