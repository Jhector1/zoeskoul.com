import {loadAgent} from './workflows'
import {createServer} from "node:http"
import {Pool} from 'pg'
import {lanes} from '@zoeskoul/ai-client/protocol'
import {ZOE_EDIT_REQUEST_MAX_BYTES} from '@zoeskoul/ai-core/zoeSourceEditLimits'
import {gateway} from './http'
import {Store,limit} from './store'
import {work} from './worker'
import {models,resolver,authorizeProject} from './registry'

const {ZOEAI_DATABASE_URL:connectionString,ZOEAI_DATA_KEY:key,ZOEAI_BUILD_SECRET:secret,ZOEAI_ROLE:role}=process.env
if(!connectionString||!key||!/^[a-f0-9]{64}$/.test(key)||key===secret||
   (role!=='gateway'&&role!=='worker'))throw Error('ZOEAI_CONFIGURATION_REQUIRED')
const pool=new Pool({connectionString,application_name:'zoeai-'+role,max:limit('POOL',12,64),connectionTimeoutMillis:3000,statement_timeout:8000})
pool.on('error',()=>console.error('ZOEAI_DATABASE_UNAVAILABLE'))
if(limit('POOL',12,64)<2)throw Error('ZOEAI_POOL_REQUIRED')
const store=new Store(pool,Buffer.from(key,'hex'))
const stop=new AbortController()
const resolve=resolver(pool)
const enabled=(process.env.ZOEAI_LANES??'').split(',')
const assigned=lanes.filter(l=>enabled.includes(l))
if(role==='worker'&&(!assigned.length||assigned.length!==enabled.length))throw Error('ZOEAI_LANES_REQUIRED')
const ready=async()=>{
  await pool.query('SELECT id FROM "ZoeAiAttempt" LIMIT 0')
  await pool.query('SELECT "clientRequestId" FROM "ZoeAiBoundRequest" LIMIT 0')
  await pool.query('SELECT 1 FROM "ZoeAiAuthorizedProject","ZoeAiWorkspaceAccess","ZoeAiActiveGrant","ZoeAiFundedMedia","ZoeAiPrivateImage" LIMIT 0')
  return !stop.signal.aborted
}
await ready()
if(role==='gateway')await loadAgent()
const unlisten=await store.listen(role==='gateway'?'zoeai_frame':'zoeai_queue')
const gatewayServer=role==='gateway'?gateway({store,authorize:scope=>authorizeProject(pool,scope),resolve,models,secret:secret??'',ready,maxBytes:2*ZOE_EDIT_REQUEST_MAX_BYTES+4096}):undefined
const server=gatewayServer??createServer(async(req,res)=>{
    if(req.method!=='GET'||!['/health/live','/health/ready'].includes(req.url!)){
      res.writeHead(404).end()
      return
    }
    const ok=req.url==='/health/live'||await ready().catch(()=>false)
    res.writeHead(ok?200:503,{'content-type':'application/json'}).end(JSON.stringify({ok,lanes:assigned}))
  })
const workers=role==='worker'?assigned.map(lane=>work(store,lane,resolve,stop.signal,s=>authorizeProject(pool,s))):[]
const cleanup=setInterval(()=>void store.maintain().catch(()=>console.error('ZOEAI_CLEANUP_FAILED')),30000)
async function drain(){
  if(stop.signal.aborted)return
  stop.abort()
  clearInterval(cleanup)
  if(gatewayServer){
    // Readiness is false already. Keep the private listener available to
    // admitted parents between turns, including their authorized child calls.
    // Bound the drain inside the existing 330s container shutdown grace.
    let timer:ReturnType<typeof setTimeout>|undefined
    const hardClose=setTimeout(()=>server.closeAllConnections(),315000).unref()
    try{
      await Promise.race([gatewayServer.drainWorkflows(),new Promise<void>(done=>{timer=setTimeout(done,300000).unref()})])
      await new Promise<void>(done=>server.close(()=>done()))
    }finally{clearTimeout(timer);clearTimeout(hardClose)}
  }else await new Promise<void>(done=>server.close(()=>done()))
  await Promise.all(workers)
  await unlisten()
  await pool.end()
}
process.once('SIGTERM',()=>void drain())
process.once('SIGINT',()=>void drain())
server.listen(limit('PORT',8080,65535),role==='worker'?'127.0.0.1':process.env.ZOEAI_BIND??'127.0.0.1')
