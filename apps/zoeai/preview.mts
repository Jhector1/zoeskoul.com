// Local acceptance only. No product network, provider key, or existing database.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile} from 'node:fs/promises'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {randomBytes,randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import {Pool} from 'pg'
import {agentEditPrompt,ZOE_CAPABILITY_CONVERSATION_POLICY} from '@zoeskoul/ai-core/projectPrompts'
import {ZOE_NATURAL_CONVERSATION_POLICY} from '@zoeskoul/ai-core/zoeConversationV2'
import {client} from '@zoeskoul/ai-client/client'
import {gateway} from './src/http'
import {Store} from './src/store'
import {work} from './src/worker'
import {authorizeProject} from './src/registry'
import {loadAgent} from './src/workflows'
import build from '../zoebuild/src/lib/build/zoeProjectAgentLoop.ts'
const {runZoeProjectAgent}=build
import {createServer} from '../../node_modules/.pnpm/node_modules/vite/dist/node/index.js'
import {chromium} from '../../node_modules/.pnpm/node_modules/playwright/index.mjs'

const host=process.env.ZOEAI_TEST_SOCKET
assert(host&&/^\/private\/tmp\/zoeai-pg\.[a-zA-Z0-9]+$/.test(host))
const out=resolve('../../tmp/zoeai-v11')
await mkdir(out,{recursive:true})
const root=await mkdtemp(out+'/preview-')
process.env.RUNNER_SHARED_SECRET=randomBytes(32).toString('hex')
process.env.RUNNER_WORKSPACE_ROOT=root
const {validateDevelopmentSourceChanges}=await import('../runner/src/services/build/tanstackDevelopmentWorkspaceWriter.ts')
const db=new Pool({host,user:'zoeai_test',database:'zoeai_restored',options:'-c role=zoeai_runtime',port:5432,max:10})
const sessionHash=(await db.query('SELECT "sessionHash" FROM "ZoeAiActiveGrant" WHERE "userId"=$1',['owner'])).rows[0].sessionHash
const scope={userId:'owner',workspaceId:'owner',projectId:'site',revision:2,sessionHash,expiresAt:Date.now()+180000,capability:'website.edit' as const}
const store=new Store(db,randomBytes(32)),secret=randomBytes(32).toString('hex')
const unlisten=await store.listen(),unqueue=await store.listen('zoeai_queue')
const home='src/routes/index.tsx',file=root+'/'+home
const initial='export const title = "Draft";'
const updated='export const title = "North Pier Studio";'
const action=(kind:string,extra={})=>JSON.stringify({kind,path:'',query:'',prefix:'',offset:0,limit:0,summary:'',edits:[],...extra})
const steps=[action('read',{path:home,limit:24000}),action('stage',{edits:[{path:home,content:updated,create:false}]}),
  action('stage',{edits:[{path:'src/routes/projects/atrium.tsx',content:'export const project="Atrium";',create:true}]}),
  action('propose',{summary:'Studio ready'})]
// Both arms get the same explicit observation window during the third
// synthetic model action. No product callback waits for the browser.
const observationWindowMs=500
let ordinal=0
const fixture=async(s,d)=>{
  await authorizeProject(db,s)
  return {providerId:'openai',model:'fixture',capabilities:{text:true,image:false,audio:false,video:false},
    async generateJsonText(request){
      await request.onReasoningSummaryDelta?.('working')
      const step=ordinal++
      const text=steps[step]
      assert(text)
      if(step===2)await delay(observationWindowMs)
      return {text,metadata:{provider:'openai',temperature:0,model:'fixture',schemaName:'fixture'}}
    }}
}
const server=gateway({store,secret,authorize:s=>authorizeProject(db,s),models:()=>[],resolve:fixture,ready:async()=>true,maxBytes:1024*1024})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const origin='http://127.0.0.1:'+server.address().port
process.env.ZOEAI_BUILD_SECRET=secret
process.env.ZOEAI_INTERNAL_URL=origin
const api=client(scope)
const stop=new AbortController()
const worker=work(store,'live-edit',fixture,stop.signal,s=>authorizeProject(db,s))
await mkdir(root+'/src/routes',{recursive:true})
await writeFile(root+'/index.html',`<!DOCTYPE html><meta charset="utf-8"><style>
body{background:#0e3542;color:#faf6dc;font:22px system-ui;padding:10vw}h1{font:7vw Georgia;margin:0.2em 0}p{color:#b7d9be}</style>
<p>FIELD NOTES &nbsp; / &nbsp; 01</p><h1 id="name"></h1><hr/>Independent architecture practice
<script type="module" src="/site.js"></script>`)
await writeFile(root+'/site.js',`import {title} from './${home}'
window.documentIdentity=crypto.randomUUID()
const render=t=>document.querySelector('h1').textContent=t
render(title)
if(import.meta.hot)import.meta.hot.accept('./${home}',m=>render(m.title))`)
await writeFile(file,initial)
const vite=await createServer({root,configFile:false,server:{host:'127.0.0.1',port:0},logLevel:'error'})
await vite.listen()
const browser=await chromium.launch({executablePath:process.env.ZOEAI_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true})
const page=await browser.newPage({viewport:{width:960,height:540}})
let reportVisibility:((id:string,documentId:string)=>void)|undefined
await page.exposeFunction('reportZoeHmrVisibility',(id:string,documentId:string)=>reportVisibility?.(id,documentId))
const project=await loadAgent()
const check=()=>authorizeProject(db,scope)
const traces=[]
try{
 for(const remote of [false,true,true,false,true,false,false,true,true,false,false,true]){
  // Let Vite acknowledge the reset in the previous document. Navigating
  // during invalidation could load a cached module before the socket attached.
  if(traces.length)await writeFile(file,initial)
  else await page.goto(vite.resolvedUrls.local[0])
  await page.getByText('Draft',{exact:true}).waitFor()
  const documentId=await page.evaluate(()=>window.documentIdentity)
  ordinal=0
  let firstToken,firstWrite,visible,writeMs
  let observedDocument:string|undefined,observedOrdinal:number|undefined
  let screenshot:Promise<boolean>|undefined
  const observationId=randomUUID()
  let start=0
  reportVisibility=(id,identity)=>{
    if(id!==observationId||visible!==undefined)return
    visible=performance.now()-start
    observedDocument=identity
    observedOrdinal=ordinal
    if(remote&&traces.length===1)
      screenshot=page.screenshot({path:out+'/during-generation.png'}).then(()=>true,()=>false)
  }
  // Install the observer before starting either arm. The Node-side receipt
  // uses the same monotonic clock as firstWrite and total, with browser IPC
  // overhead included. The document identity detects a reload masquerading as HMR.
  await page.evaluate(({id,expected})=>{
    const heading=document.querySelector('h1')
    if(!heading)throw Error('Missing HMR heading')
    const observer=new MutationObserver(()=>{
      if(heading.textContent!==expected)return
      observer.disconnect()
      void window.reportZoeHmrVisibility(id,window.documentIdentity)
    })
    observer.observe(heading,{childList:true,characterData:true,subtree:true})
  },{id:observationId,expected:'North Pier Studio'})
  start=performance.now()
  const input={workspace:{version:2,language:'web',nodes:[
    {id:'src',kind:'folder',name:'src',parentId:null},{id:'routes',kind:'folder',name:'routes',parentId:'src'},
    {id:'index',kind:'file',name:'index.tsx',parentId:'routes',content:initial}].map(n=>({...n,createdAt:1,updatedAt:1}))},
    project:{title:'Studio',stackId:'tanstack-start-v1',sourceVersion:2,activePath:home},
    userRequest:'Rename the studio and add a project route',system:remote?'':agentEditPrompt({ZOE_CAPABILITY_CONVERSATION_POLICY,ZOE_NATURAL_CONVERSATION_POLICY}),conversation:[],maxSteps:4,
    generate:async(request,step)=>{
      assert.equal(step,ordinal)
      const id='zb-'+randomUUID()
      return api.run({id,provider:'openai',model:'fixture',request,summary:true,commentary:false},
         {...request,onReasoningSummaryDelta:()=>{firstToken??=performance.now()-start}})
    },
    checkpoint:async state=>{
      if(!state.stagedEdits.length||firstWrite!==undefined)return
      const toolStart=performance.now()
      await check()
      const changes=validateDevelopmentSourceChanges([home],state.stagedEdits)
      assert.equal(changes[0].content,updated)
      assert.equal(state.phase,'working')
      await writeFile(file,changes[0].content)
      writeMs=performance.now()-toolStart
      firstWrite=performance.now()-start
      // Do not block or pace the agent using browser observation. The fixture
      // model delay, not this callback, provides a controlled overlap window.
    }}
  const result=remote?await runZoeProjectAgent({...input,authority:{scope,check}}):(await project(input)).value
  const total=performance.now()-start
  reportVisibility=undefined
  assert(firstToken!==undefined&&firstWrite!==undefined&&visible!==undefined,'Missing progress, write or independent HMR observation before completion')
  assert(visible>firstWrite&&firstWrite>firstToken&&total>visible,'HMR must arrive before completion without blocking generation')
  assert.equal(observedDocument,documentId)
  assert(observedOrdinal!==undefined&&observedOrdinal<steps.length,'HMR must arrive before the final model action')
  assert.equal(await page.evaluate(()=>window.documentIdentity),documentId)
  assert.equal(JSON.parse(result.text).edits.length,2)
  if(screenshot)assert(await screenshot,'Warmup screenshot failed')
  traces.push({remote,warmup:traces.length<2,firstToken,firstWrite,writeMs,visible,total,
    writeToVisible:visible-firstWrite,overlapMs:total-visible,observationWindowMs})
 }
 console.log('HMR_PASS',JSON.stringify(traces))
 await writeFile(out+'/hmr.json',JSON.stringify(traces,null,2))
}finally{
 stop.abort()
 await worker
 await browser.close()
 await vite.close()
 server.close()
 await unlisten()
 await unqueue()
 await db.end()
}
