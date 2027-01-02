import type {retirementAuthority} from './retirementAuthority'
import {retirementRoute} from '@zoeskoul/storage-client/protocol'
import type {objectAuthority} from './objectAuthority'
import {objectRoutes,objectMetadataHeader,bufferedIdentity} from '@zoeskoul/storage-client/protocol'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {publicationReadRoute,publicationWriteRoute,publicationMetadataHeader,checkedPublication,type PublicationWrite} from '@zoeskoul/storage-client/protocol'
import {validPublicationLength} from '@zoeskoul/storage-core/publicationIdentity'
import {ZOEBUILD_TIMING} from '@zoeskoul/build-contracts'
import type {publicationAuthority} from './publicationAuthority'
import type {Pool} from 'pg'
import {thumbnailReadRoute,thumbnailWriteRoute,thumbnailFrameMax,routes,catalogReadRoute,inspectionRoute,deliveryRoute,completionRoute,originalStartRoute,originalPartRoute,originalPartFrameMax,originalWriteMetadataMax,proof,matches,type Peer} from '@zoeskoul/storage-client/protocol'
import {CatalogReadUnavailable,type authority} from './authority'
import type {mailAuthority} from './mailAuthority'
import type {originalWrites} from './originalWrites'
import type {thumbnailAuthority} from './thumbnailAuthority'
import {mailRoutes,mailGrantHeader,validMailGrant} from '@zoeskoul/storage-client/mail'
import {MAIL_PAYLOAD_LIMITS,MAIL_INVENTORY_RESPONSE_MAX} from '@zoeskoul/storage-core/mailIdentity'

export function gateway(db:Pool,keys:Record<Exclude<Peer,'hosting'|'source'>,string>&{hosting?:string,source?:string},service:Omit<ReturnType<typeof authority>,'inspect'|'complete'|'catalogRead'>&Partial<Pick<ReturnType<typeof authority>,'inspect'|'complete'|'catalogRead'>>,mail?:ReturnType<typeof mailAuthority>,writes?:ReturnType<typeof originalWrites>,thumbnail?:ReturnType<typeof thumbnailAuthority>,publication?:ReturnType<typeof publicationAuthority>,objects?:ReturnType<typeof objectAuthority>,retirement?:ReturnType<typeof retirementAuthority>){
  // Retain the existing eight data handlers, reserving two for short AI reads
  // when long multipart verification is saturated. One separate readiness
  // probe fits alongside the eight data handlers and maintenance in the pool.
  const dataLimit=8,verificationLimit=6,mailMax=Math.max(...Object.values(MAIL_PAYLOAD_LIMITS))
  let active=0,verifications=0,publicationActive=0,checkingReady=0,draining=false
  let drainPromise:Promise<void>|undefined
  let handlersDrained:(()=>void)|undefined
  const publicationRequestMs=ZOEBUILD_TIMING.storage.r2MaximumRequestMs+10_000
  let readiness:Promise<number>|undefined
  async function checkReady(){
    await db.query('SELECT 1 FROM "ZoeStorageMultipart","ZoeStorageImage","ZoeAiFundedMedia","ZoeStorageNonce" LIMIT 0')
    if(service.catalogRead)await db.query('SELECT 1 FROM "ZoeStorageCatalogRead" LIMIT 0')
    if(service.inspect)await db.query('SELECT 1 FROM "ZoeStorageOriginalInspection","ZoeStorageOriginalDelivery" LIMIT 0')
    if(service.complete)await db.query('SELECT 1 FROM "ZoeStorageCompletionPart" LIMIT 0')
    const access=await db.query(`SELECT 1 WHERE current_user='zoestorage_runtime'
      AND has_table_privilege('"ZoeStorageNonce"','INSERT')
      AND has_table_privilege('"ZoeStorageNonce"','DELETE')
      AND NOT has_table_privilege('"BuildMediaAsset"','UPDATE,DELETE,INSERT')
      AND NOT has_table_privilege('"MailPrivateObject"','SELECT')
      AND NOT has_table_privilege('"PlatformResourceAccount"','UPDATE')`)
    return (access.rowCount===1&&(!mail||await mail.ready())&&(!writes||await writes.ready())&&(!thumbnail||await thumbnail.ready())&&(!publication||await publication.ready())&&(!objects||await objects.ready())&&(!retirement||await retirement.ready())?204:503)
  }
  const server=createServer({requestTimeout:publication?publicationRequestMs:10_000,headersTimeout:5000,maxHeaderSize:4096},async(req,res)=>{
    res.setHeader('cache-control','no-store')
    const end=(status:number)=>{res.statusCode=status;res.end()}
    if(req.method==='GET'&&req.url==='/health')return end(204)
    if(draining)return end(503)
    const ready=req.method==='GET'&&req.url==='/ready'
    const catalogRead=req.url===catalogReadRoute&&!!service.catalogRead
    const inspection=req.url===inspectionRoute&&!!service.inspect
    const delivery=req.url===deliveryRoute&&!!service.inspect
    const completion=req.url===completionRoute&&!!service.complete
    const start=req.url===originalStartRoute&&!!writes
    const part=req.url===originalPartRoute&&!!writes
    const thumbRead=req.url===thumbnailReadRoute&&!!thumbnail
    const thumbWrite=req.url===thumbnailWriteRoute&&!!thumbnail
    const pubRead=req.url===publicationReadRoute&&!!publication
    const pubWrite=req.url===publicationWriteRoute&&!!publication
    const pub=pubRead||pubWrite
    const objectPath=retirement&&req.url===retirementRoute?retirementRoute:objects&&Object.values(objectRoutes).find(path=>req.url===path)
    const buffered=objectPath===objectRoutes.put
    const identity=req.headers['x-storage-peer']
    if(identity!==undefined&&!(identity==='hosting'&&pub&&keys.hosting)&&!(identity==='source'&&objectPath===objectRoutes.stream&&keys.source))return end(403)
    const peer=identity==='source'?'source':identity==='hosting'?'hosting':objectPath||pub||req.url===routes.build||thumbRead||thumbWrite||catalogRead||inspection||delivery||completion||start||part?'build':req.url===routes.ai?'ai':null
    const operation=mail&&(req.url===mailRoutes.read?'read':req.url===mailRoutes.put?'put':req.url===mailRoutes.inventory?'inventory':req.url===mailRoutes.audit?'audit':null)
    const background=pub||peer==='source'||peer==='build'||!!operation
    if(!ready&&(req.method!=='POST'||(!peer&&!operation)||req.headers['content-type']!==(operation||part||thumbWrite||pubWrite||buffered?'application/octet-stream':'application/json')))return end(404)
    if(ready?checkingReady>=8:active>=dataLimit||(background&&verifications>=verificationLimit)||(pub&&publicationActive>=2))return end(503)
    if(ready)checkingReady++
    else{
      active++
      if(background)verifications++
      if(pub)publicationActive++
    }
    const abort=new AbortController()
    // When the optional streaming lane is enabled, ordinary metadata/body
    // requests retain the existing 10-second receiving deadline. A large
    // authenticated publication has a separately bounded receiving window.
    const receiveDeadline=setTimeout(()=>{if(!req.complete){abort.abort();req.destroy()}},pubWrite?publicationRequestMs:10_000)
    receiveDeadline.unref()
    req.once('end',()=>clearTimeout(receiveDeadline))
    // Keep the slot until work AND response transmission finish. Disconnecting
    // must not free capacity while an uncancellable object read is still active.
    let workDone=false,released=false
    const release=()=>{
      if(released||!workDone||(!res.writableFinished&&!res.destroyed))return
      released=true
      if(ready)checkingReady--
      else{
        active--
        if(background)verifications--
        if(pub)publicationActive--
      }
      if(!active&&!checkingReady)handlersDrained?.()
    }
    res.once('finish',release)
    res.once('close',()=>{abort.abort();release()})
    try{
      if(ready){
        // Overlapping health checks share only the in-flight query. Never
        // cache success across probes or hide an authority failure.
        readiness??=checkReady().finally(()=>{readiness=undefined})
        const status=await readiness
        return end(draining?503:status)
      }
      if(operation&&mail){
        const token=req.headers[mailGrantHeader]
        if(!validMailGrant(token))return end(403)
        const size=Number(req.headers['content-length'])
        if(!Number.isSafeInteger(size)||(operation!=='put'?size!==0:size<1||size>mailMax))return end(413)
        if(operation==='inventory'){
          const items=await mail.inventory(token,abort.signal)
          abort.signal.throwIfAborted()
          const bytes=Buffer.from(JSON.stringify(items))
          if(bytes.length>MAIL_INVENTORY_RESPONSE_MAX)throw Error('STORAGE_MAIL_INVENTORY_SIZE')
          res.setHeader('content-type','application/json')
          res.setHeader('content-length',bytes.length)
          return res.end(bytes)
        }
        if(operation==='audit'){
          const result=await mail.audit(token,abort.signal)
          abort.signal.throwIfAborted()
          res.setHeader('x-storage-digest',result.sha256)
          return end(204)
        }
        if(operation==='read'){
          const result=await mail.read(token,abort.signal)
          abort.signal.throwIfAborted()
          res.setHeader('x-storage-digest',result.sha256)
          res.setHeader('content-type','application/octet-stream')
          res.setHeader('content-length',result.bytes.length)
          return res.end(result.bytes)
        }
        const result=await mail.put(token,async ref=>{
          if(size!==ref.byteLength)throw Error('STORAGE_MAIL_SIZE')
          const bytes=Buffer.alloc(size)
          let offset=0
          for await(const chunk of req){
            if(offset+chunk.length>size)throw Error('STORAGE_MAIL_SIZE')
            bytes.set(chunk,offset);offset+=chunk.length
          }
          if(offset!==size)throw Error('STORAGE_MAIL_SIZE')
          abort.signal.throwIfAborted()
          return bytes
        },abort.signal)
        abort.signal.throwIfAborted()
        res.setHeader('x-storage-digest',result.sha256)
        res.setHeader('x-storage-result',result.result)
        return end(204)
      }
      if(!peer)return end(404)
      const peerKey=keys[peer];if(!peerKey)return end(403)
      const time=String(req.headers['x-storage-time']),nonce=String(req.headers['x-storage-nonce'])
      if(!/^\d{13}$/.test(time)||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(nonce))return end(403)
      // Large publication uploads authenticate their signed metadata before
      // reading any body. Never route them through the buffered frame path.
      if(buffered&&objects){
        const body=req.headers[objectMetadataHeader]
        if(typeof body!=='string'||body.length>2048||Math.abs(Date.now()-Number(time))>30_000||
          !matches(req.headers['x-storage-proof'],proof(peer,peerKey,body,time,nonce,objectRoutes.put)))return end(403)
        const input=JSON.parse(body)
        bufferedIdentity(input)
        if(Number(req.headers['content-length'])!==input.byteLength)return end(413)
        const claim=await db.query(`INSERT INTO "ZoeStorageNonce" VALUES ($1,clock_timestamp()+interval '2 minutes') ON CONFLICT DO NOTHING`,[nonce])
        if(!claim.rowCount)return end(403)
        const result=await objects.put(input,async()=>{
          const bytes=Buffer.alloc(input.byteLength)
          let offset=0
          for await(const chunk of req){bytes.set(chunk,offset);offset+=chunk.length}
          if(offset!==bytes.length)throw Error('STORAGE_LENGTH')
          return bytes
        },abort.signal)
        res.setHeader('x-storage-digest',result.sha256)
        res.setHeader('x-storage-result',result.result)
        return end(204)
      }
      if(pubWrite&&publication){
        const body=req.headers[publicationMetadataHeader],size=Number(req.headers['content-length'])
        if(typeof body!=='string'||body.length>2048||!validPublicationLength(size))return end(413)
        if(Math.abs(Date.now()-Number(time))>30_000||!matches(req.headers['x-storage-proof'],proof(peer,peerKey,body,time,nonce,publicationWriteRoute)))return end(403)
        const input=JSON.parse(body) as PublicationWrite
        checkedPublication(input,true)
        if(size!==input.byteLength)return end(413)
        const claim=await db.query(`INSERT INTO "ZoeStorageNonce" VALUES ($1,clock_timestamp()+interval '2 minutes')
          ON CONFLICT DO NOTHING`,[nonce])
        if(!claim.rowCount)return end(403)
        abort.signal.throwIfAborted()
        const result=await publication.write(input,req.iterator({destroyOnReturn:false}),abort.signal)
        abort.signal.throwIfAborted()
        res.setHeader('x-storage-digest',result.sha256)
        res.setHeader('x-storage-result',result.result)
        return end(204)
      }
      const size=Number(req.headers['content-length'])
      if(!Number.isSafeInteger(size)||size<2||size>(part?originalPartFrameMax:thumbWrite?thumbnailFrameMax:4096))return end(413)
      // The route-specific cap above bounds the single private frame.
      // Never parse an incomplete frame or retain a second list of chunks.
      const frame=Buffer.alloc(size)
      let received=0
      for await(const chunk of req){
        if(received+chunk.length>size)return end(413)
        frame.set(chunk,received)
        received+=chunk.length
      }
      if(received!==size)return end(400)
      abort.signal.throwIfAborted()
      let metadata=frame,partBytes:Buffer|undefined
      if(part||thumbWrite){
        if(frame.length<6)return end(400)
        const n=frame.readUInt32BE(0)
        if(n<2||n>originalWriteMetadataMax||4+n>=frame.length)return end(400)
        metadata=frame.subarray(4,4+n);partBytes=frame.subarray(4+n)
      }
      const body=new TextDecoder('utf-8',{fatal:true}).decode(metadata)
      if(Math.abs(Date.now()-Number(time))>30_000||!matches(req.headers['x-storage-proof'],proof(peer,peerKey,body,time,nonce,objectPath??(pubRead?publicationReadRoute:thumbRead?thumbnailReadRoute:thumbWrite?thumbnailWriteRoute:catalogRead?catalogReadRoute:inspection?inspectionRoute:delivery?deliveryRoute:completion?completionRoute:start?originalStartRoute:part?originalPartRoute:peer==='hosting'?publicationReadRoute:peer==='source'?objectRoutes.stream:routes[peer]))))return end(403)
      const claim=await db.query(`INSERT INTO "ZoeStorageNonce" VALUES ($1,clock_timestamp()+interval '2 minutes')
        ON CONFLICT DO NOTHING`,[nonce])
      if(!claim.rowCount)return end(403)
      abort.signal.throwIfAborted()
      if(objectPath===retirementRoute&&retirement){
        await retirement.retire(JSON.parse(body),abort.signal)
        return end(204)
      }
      if(objectPath===objectRoutes.stat&&objects){
        const n=await objects.stat(JSON.parse(body),abort.signal)
        res.setHeader('x-storage-length',n===null?'absent':String(n))
        return end(204)
      }
      if(pubRead&&publication||objectPath===objectRoutes.stream&&objects){
        const result=pubRead?await publication!.read(JSON.parse(body),abort.signal):await objects!.stream(JSON.parse(body),abort.signal,peer==='source')
        if('size' in result)res.setHeader('x-storage-length',String(result.size))
        res.setHeader('content-type','application/octet-stream')
        res.setHeader('x-storage-digest',result.sha256)
        for await(const chunk of result.bytes){
          abort.signal.throwIfAborted()
          if(!res.write(chunk))await once(res,'drain',{signal:abort.signal})
        }
        abort.signal.throwIfAborted()
        return res.end()
      }
      if(thumbRead&&thumbnail){
        const result=await thumbnail.read(JSON.parse(body),abort.signal)
        abort.signal.throwIfAborted()
        if(result===null)return end(204)
        res.setHeader('x-storage-digest',result.sha256)
        res.setHeader('content-type','application/octet-stream')
        res.setHeader('content-length',result.bytes.length)
        return res.end(result.bytes)
      }
      if(thumbWrite&&thumbnail&&partBytes){
        const result=await thumbnail.write(JSON.parse(body),partBytes,abort.signal)
        abort.signal.throwIfAborted()
        res.setHeader('x-storage-digest',result.sha256)
        res.setHeader('x-storage-result',result.result)
        return end(204)
      }
      if(catalogRead&&service.catalogRead||objectPath===objectRoutes.read&&objects){
        const result=await (catalogRead?service.catalogRead!:objects!.read)(JSON.parse(body),abort.signal)
        abort.signal.throwIfAborted()
        res.setHeader('x-storage-digest',result.sha256)
        res.setHeader('content-type','application/octet-stream')
        res.setHeader('content-length',result.bytes.length)
        return res.end(result.bytes)
      }
      if(start&&writes){
        const result=await writes.start(JSON.parse(body),abort.signal)
        abort.signal.throwIfAborted()
        res.setHeader('x-storage-upload-id',result.uploadId)
        res.setHeader('x-storage-digest',result.sha256)
        return end(204)
      }
      if(part&&writes&&partBytes){
        const result=await writes.part(JSON.parse(body),partBytes,abort.signal)
        abort.signal.throwIfAborted()
        res.setHeader('x-storage-etag',result.etag)
        res.setHeader('x-storage-digest',result.sha256)
        return end(204)
      }
      if((inspection||delivery)&&service.inspect){
        const result=await service.inspect(JSON.parse(body),abort.signal,delivery?'delivery':'inspection')
        abort.signal.throwIfAborted()
        res.setHeader('x-storage-digest',result.sha256)
        if(!result.bytes)return end(204)
        res.setHeader('x-storage-range',result.range!)
        res.setHeader('x-storage-range-digest',result.rangeDigest!)
        res.setHeader('content-type','application/octet-stream')
        res.setHeader('content-length',result.bytes.length)
        return res.end(result.bytes)
      }
      if(completion&&service.complete){
        const result=await service.complete(JSON.parse(body),abort.signal)
        abort.signal.throwIfAborted()
        res.setHeader('x-storage-digest',result.sha256)
        return end(204)
      }
      if(peer==='build'){
        const result=await service.verify(JSON.parse(body),abort.signal)
        abort.signal.throwIfAborted()
        res.setHeader('x-storage-digest',result.sha256)
        return end(204)
      }
      const bytes=await service.image(JSON.parse(body),abort.signal)
      abort.signal.throwIfAborted()
      res.setHeader('content-type','application/octet-stream')
      res.setHeader('content-length',bytes.length)
      res.end(bytes)
    }catch(error){
      if(!res.destroyed){
        if(!res.headersSent)end(ready||(catalogRead&&error instanceof CatalogReadUnavailable)?503:403)
        else res.destroy()
      }
    }finally{clearTimeout(receiveDeadline);workDone=true;release()}
  })
  server.maxConnections=64
  server.on('close',()=>{draining=true})
  return {server,drain(){
    if(drainPromise)return drainPromise
    draining=true
    const handlers=new Promise<void>(resolve=>{
      if(!active&&!checkingReady)resolve()
      else handlersDrained=resolve
    })
    const connections=new Promise<void>(resolve=>server.close(()=>resolve()))
    return drainPromise=Promise.all([handlers,connections]).then(()=>{})
  }}
}
