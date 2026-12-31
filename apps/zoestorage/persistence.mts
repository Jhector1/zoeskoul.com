import assert from 'node:assert/strict'
import {Pool} from 'pg'
import {resolve} from 'node:path'
import {createHash,randomBytes} from 'node:crypto'
import {gateway} from './src/http'
import {objectAuthority} from './src/objectAuthority'
import {remoteMediaStore,streamRevision,measureObject} from '@zoeskoul/storage-client/client'
import {buildMediaObjectKey,variantKey} from '@zoeskoul/storage-core/keys'
import type {BuildMediaPrivateObjectStore} from '@zoeskoul/storage-core/projectMediaStorage'
const root=process.env.STORAGE_FIXTURE_ROOT
assert(root&&root.startsWith(resolve('.cache')+'/rehearse.')&&/\/rehearse\.[A-Za-z0-9]{8}$/.test(root))
const connection={host:'127.0.0.1',port:58438,database:'storage_objects'}
const admin=new Pool({...connection,user:'storage_test'})
assert.equal((await admin.query('SHOW data_directory')).rows[0].data_directory,root+'/db')
const random=()=>randomBytes(32).toString('hex')
const password=random()
await admin.query("ALTER ROLE zoestorage_runtime PASSWORD '"+password+"'")
const db=new Pool({...connection,user:'zoestorage_runtime',password})
const keys={build:random(),ai:random()}
process.env.ZOESTORAGE_BUILD_SECRET=keys.build
const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex')
const scope={buildProjectId:'site',ownerId:'owner'}
const buffer=new Map<string,Buffer>()
let puts=0,lost=false
const store:BuildMediaPrivateObjectStore={
 async read(key){return buffer.get(key)??null},
 async putIfAbsent(input){
  puts++
  buffer.set(input.key,Buffer.from(input.bytes))
  if(lost)throw Error('lost')
  return 'created'
 }
}
const meter={async stat(key:string){return buffer.has(key)?BigInt(buffer.get(key)!.length):null}}
const objects=objectAuthority(db,{original:store,variant:store,media:meter,publication:meter,
 chunks:{async *readChunks(key){yield buffer.get(key)!}}})
const refuse=async()=>{throw Error('unavailable')}
const api=gateway(db,keys,{verify:refuse,image:refuse},undefined,undefined,undefined,undefined,objects)
await new Promise<void>(resolve=>api.server.listen(0,'127.0.0.1',resolve))
const address=api.server.address()
assert(address&&typeof address==='object')
process.env.ZOESTORAGE_INTERNAL_URL='http://127.0.0.1:'+address.port
const original=remoteMediaStore('original'),variant=remoteMediaStore('variant')
async function hold(operation:string,n:number){
 await admin.query(`INSERT INTO "PlatformResourceReservation"("userId",resource,"operationKey","maximumUnits")
 VALUES ('owner','build_managed_binary_bytes',$1,$2)`,[operation,n])
}
try{
 assert.equal((await fetch(process.env.ZOESTORAGE_INTERNAL_URL+'/ready')).status,204)
 await assert.rejects(db.query('SELECT * FROM "BuildManagedBinaryRevision"'))
 const assetId='asset_'+'c'.repeat(32),bytes=Buffer.from('managed'),sha256=hash(bytes),mimeType='image/png'
 const key=buildMediaObjectKey(scope,assetId,sha256),upload={key,bytes,sha256,mimeType}
 await admin.query(`INSERT INTO "BuildManagedBinaryUploadIntent" ("ownerId","buildProjectId","assetId","plannedBaseVersion","objectKey",sha256,"mimeType","byteLength","updatedAt") VALUES ('owner','site',$1,2,$2,$3,$4,$5,now())`,[assetId,key,sha256,mimeType,bytes.length])
 await assert.rejects(original.putIfAbsent(upload))
 await hold(assetId,bytes.length)
 await assert.rejects(original.putIfAbsent({...upload,mimeType:'image/jpeg'}))
 assert.equal(puts,0)
 lost=true
 await assert.rejects(original.putIfAbsent(upload))
 lost=false
 assert.equal(await original.putIfAbsent(upload),'already-exists')
 assert.deepEqual(await original.read(key),bytes)
 assert.equal(puts,1)
 assert.equal(await measureObject({key,ownerId:'owner',verifyDigest:true}),BigInt(bytes.length))
 await assert.rejects(measureObject({key,ownerId:'other',verifyDigest:false}))
 await admin.query(`UPDATE "BuildManagedBinaryUploadIntent" SET state='uploaded' WHERE "assetId"=$1`,[assetId])
 await assert.rejects(original.read(key))
 await admin.query(`INSERT INTO "BuildManagedBinaryRevision" ("ownerId","buildProjectId","sourceVersion",manifest) VALUES ('owner','site',1,$1)`,
 [JSON.stringify({...scope,sourceVersion:1,bindings:[{assetId,objectKey:key,sha256,byteLength:bytes.length,mimeType,path:'a.png'}]})])
 const chunks=[]
 for await(const chunk of streamRevision(key))chunks.push(chunk)
 assert.deepEqual(Buffer.concat(chunks),bytes)
 buffer.set(key,Buffer.from('corrupt'))
 await assert.rejects(original.read(key))
 const id='asset_'+'d'.repeat(32),pending=buildMediaObjectKey(scope,id,sha256)
 await admin.query(`INSERT INTO "BuildMediaAsset"(id,"buildProjectId","ownerId","objectKey",sha256,kind,origin,visibility,state,"mimeType","byteLength","updatedAt",width,height)
 VALUES ($1,'site','owner',$2,$3,'image','uploaded','private','pending',$4,$5,now(),2,2)`,[id,pending,sha256,mimeType,bytes.length])
 await hold('media-upload:'+id,bytes.length)
 await Promise.allSettled([1,2].map(()=>original.putIfAbsent({...upload,key:pending})))
 assert.equal(puts,2)
 assert.deepEqual(await original.read(pending),bytes)
 // A storage hold cannot stand in for a funded generation, and the
 // underlying credit reservation remains owned by the billing transaction.
 const generatedId='asset_'+'e'.repeat(32),generatedKey=buildMediaObjectKey(scope,generatedId,sha256)
 const generated={...upload,key:generatedKey}
 await admin.query(`INSERT INTO "BuildMediaAsset"(id,"buildProjectId","ownerId","objectKey",sha256,kind,origin,visibility,state,"mimeType","byteLength","updatedAt",width,height,"providerId","modelId")
 VALUES ($1,'site','owner',$2,$3,'image','generated','private','pending',$4,$5,now(),2,2,'openai','fixture')`,[generatedId,generatedKey,sha256,mimeType,bytes.length])
 await hold('media-original:synthetic-job',bytes.length)
 await assert.rejects(original.putIfAbsent(generated))
 await admin.query(`INSERT INTO "AiCreditReservation"(id,"userId","idempotencyKey",status,"maximumUnits","settledUnits","pricingVersionId","conversionVersionId","creditUnitsPerCredit","creditValueUsdNano","markupNumerator","markupDenominator")
 VALUES ('synthetic-credit','owner','synthetic-job','reserved',100,0,'fixture','fixture',1,1,1,1)`)
 await admin.query(`INSERT INTO "BuildMediaGenerationJob"(id,"ownerId","buildProjectId",kind,"providerId","modelId","requestSha256","assetId",state,funding,"creditReservationId","utcDay","dailySlot","updatedAt")
 VALUES ('synthetic-job','owner','site','image','openai','fixture',repeat('d',64),$1,'dispatching','credit-metered','synthetic-credit','2026-10-01',2,now())`,[generatedId])
 assert.equal(await original.putIfAbsent(generated),'created')
 assert.deepEqual(await original.read(generatedKey),bytes)
 assert.equal((await admin.query(`SELECT status FROM "AiCreditReservation" WHERE id='synthetic-credit'`)).rows[0].status,'reserved')
 const source='asset_'+'a'.repeat(32),digest=(await admin.query('SELECT sha256 FROM "BuildMediaAsset" WHERE id=$1',[source])).rows[0].sha256
 const identity=variantKey('owner','site',source,digest,'image-card-v1')
 await admin.query(`INSERT INTO "BuildMediaOptimizationAttempt"(identity,"ownerId","buildProjectId","sourceAssetId","sourceSha256","profileId","utcDay","dailySlot",state)
 VALUES ($1,'owner','site',$2,$3,'image-card-v1','2026-12-31',1,'reserved')`,[identity,source,digest])
 await hold('media-variant:'+hash(identity),20*1024*1024)
 const output={key:identity+'/'+sha256,bytes,sha256,mimeType:'image/webp'}
 assert.equal(await variant.putIfAbsent(output),'created')
 assert.deepEqual(await variant.read(output.key),bytes)
 await assert.rejects(variant.putIfAbsent({...output,key:identity+'/'+hash('other'),bytes:Buffer.from('other'),sha256:hash('other')}))
 await admin.query('UPDATE "CodeProject" SET "archivedAt"=now() WHERE id=$1',['code'])
 await assert.rejects(variant.read(output.key))
 await assert.rejects(original.read(pending))
 console.log('STORAGE_SQL_MANAGED_HISTORY_BUFFERED_DERIVATIVE_MEASUREMENT_LOST_RESPONSE_PASS')
}finally{await api.drain();await db.end();await admin.end()}
