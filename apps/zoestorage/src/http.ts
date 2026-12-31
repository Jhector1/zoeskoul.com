import {createServer} from 'node:http'
import type {Pool} from 'pg'
import {routes,proof,matches,type Peer} from '@zoeskoul/storage-client/protocol'
import type {authority} from './authority'

export function gateway(db:Pool,keys:Record<Peer,string>,service:ReturnType<typeof authority>){
  let active=0,draining=false
  const server=createServer({requestTimeout:10_000,headersTimeout:5000,maxHeaderSize:4096},async(req,res)=>{
    res.setHeader('cache-control','no-store')
    const end=(status:number)=>{res.statusCode=status;res.end()}
    if(req.method==='GET'&&req.url==='/health')return end(204)
    if(draining||active>=8)return end(503)
    active++
    const abort=new AbortController()
    res.on('close',()=>abort.abort())
    try{
      if(req.method==='GET'&&req.url==='/ready'){
        await db.query('SELECT 1 FROM "ZoeStorageMultipart","ZoeStorageImage","ZoeAiFundedMedia","ZoeStorageNonce" LIMIT 0')
        const access=await db.query(`SELECT 1 WHERE current_user='zoestorage_runtime'
          AND has_table_privilege('"ZoeStorageNonce"','INSERT')
          AND has_table_privilege('"ZoeStorageNonce"','DELETE')
          AND NOT has_table_privilege('"BuildMediaAsset"','UPDATE,DELETE,INSERT')
          AND NOT has_table_privilege('"MailPrivateObject"','SELECT')
          AND NOT has_table_privilege('"PlatformResourceAccount"','UPDATE')`)
        return end(access.rowCount===1?204:503)
      }
      const peer=req.url===routes.build?'build':req.url===routes.ai?'ai':null
      if(!peer||req.method!=='POST'||req.headers['content-type']!=='application/json')return end(404)
      const time=String(req.headers['x-storage-time']),nonce=String(req.headers['x-storage-nonce'])
      if(!/^\d{13}$/.test(time)||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(nonce))return end(403)
      const size=Number(req.headers['content-length'])
      if(!Number.isSafeInteger(size)||size<2||size>4096)return end(413)
      const chunks:Buffer[]=[]
      for await(const chunk of req)chunks.push(chunk)
      const body=Buffer.concat(chunks).toString('utf8')
      if(Math.abs(Date.now()-Number(time))>30_000||!matches(req.headers['x-storage-proof'],proof(peer,keys[peer],body,time,nonce)))return end(403)
      const claim=await db.query(`INSERT INTO "ZoeStorageNonce" VALUES ($1,clock_timestamp()+interval '2 minutes')
        ON CONFLICT DO NOTHING`,[nonce])
      if(!claim.rowCount)return end(403)
      if(peer==='build'){
        const result=await service.verify(JSON.parse(body),abort.signal)
        res.setHeader('x-storage-digest',result.sha256)
        return end(204)
      }
      const bytes=await service.image(JSON.parse(body))
      res.setHeader('content-type','application/octet-stream')
      res.setHeader('content-length',bytes.length)
      res.end(bytes)
    }catch{
      if(!res.headersSent)end(req.url==='/ready'?503:403)
      else res.destroy()
    }finally{active--}
  })
  server.maxConnections=64
  server.on('close',()=>{draining=true})
  return {server,drain(){draining=true;return new Promise<void>(resolve=>server.close(()=>resolve()))}}
}
