import {runWorkflow} from '@zoeskoul/ai-client/workflow'
import type {ZoeAgentCheckpointState} from '../../zoebuild/src/lib/build/zoeAgentCheckpointState'
import {it,expect,describe,afterAll,beforeAll,vi} from 'vitest'
import {Pool} from 'pg'
import {spawn} from 'node:child_process'
import {createServer} from 'node:net'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {readFileSync} from 'node:fs'
import {videoGenerationFingerprint} from '@zoeskoul/ai-core/zoeVideoGenerationInput'
import {imageClient,videoClient} from '@zoeskoul/ai-core/mediaClient'
import {mediaGenerationFingerprint} from '@zoeskoul/ai-core/zoeMediaGeneration'
import {ZOE_OPENAI_IMAGE_MODEL,ZOE_GEMINI_VIDEO_MODEL} from '@zoeskoul/ai-core/mediaModels'
import {client,remoteTransport} from '@zoeskoul/ai-client/client'
import {digest,headers,type Scope,type TextDispatch} from '@zoeskoul/ai-client/protocol'
import {AiJsonIncompleteResponseError,type AiJsonRequest} from '@zoeskoul/ai-json'
import {gateway} from './http'
import {Store} from './store'
import {step,work,type Resolve} from './worker'
import {authorizeProject,models,checkBinding,resolver} from './registry'

const host=process.env.ZOEAI_TEST_SOCKET
const scope:Scope={userId:'owner',workspaceId:'owner',projectId:'first',capability:'website.edit'}
const secret=randomBytes(32).toString('hex')
const key=randomBytes(32)
const request={user:'private customer text',system:'private instructions',schemaName:'test'}
const output={text:'{"ok":true}',metadata:{provider:'openai',temperature:0,model:'fixture',schemaName:'test'}}
const job=():TextDispatch=>({id:'zb-'+randomUUID(),provider:'openai',model:'fixture',request,summary:true,commentary:true})
const projectFixture=()=> ({workspace:{version:2,language:'web',nodes:[{id:'home',kind:'file',name:'index.tsx',parentId:null,content:'export const value=1;',createdAt:1,updatedAt:1}]},conversation:[],userRequest:'Create the landing page',system:'Build',
      project:{title:'Fixture',stackId:'react-v1',sourceVersion:2,activePath:null},maxSteps:2})
const projectStep=(step:number)=>({text:JSON.stringify(step===0?{kind:'read',path:'index.tsx',query:'',prefix:'',offset:0,limit:24000,summary:'',edits:[]}:{kind:'propose',path:'',query:'',prefix:'',offset:0,limit:0,summary:'Ready',edits:[{path:'landing.html',create:true,content:'<h1>Welcome</h1>'}]})})
const metadata={providerId:'openai',model:'fixture',capabilities:{text:true as const,image:false,audio:false,video:false}}
const resolve:Resolve=async()=>({...metadata,async generateJsonText(input){
  await input.onReasoningSummaryDelta?.('progress')
  await input.onCommentaryMessage?.({outputIndex:0,text:'working'})
  return output
}})
it('keeps product transport and the mail bridge free of provider calls',()=>{
  for(const file of ['zoebuild/src/lib/build/createZoeBuildAiPlanner.ts','zoebuild/src/app/api/zoemail/route.ts','zoemail/src/studio.ts']){
    const source=readFileSync(new URL('../../'+file,import.meta.url),'utf8')
    expect(source).not.toMatch(/create(OpenAi|DeepSeekAi|ClaudeAi|GeminiAi)JsonTransport|api\.openai|api\.deepseek|OPENAI_API_KEY|from ["']openai["']/)
  }
})
describe.skipIf(!host)('private PostgreSQL attempt protocol',()=>{
  if(host&&!/^\/private\/tmp\/zoeai-pg\.[a-zA-Z0-9]+$/.test(host))throw Error('unsafe fixture')
  const db=new Pool({host,user:'zoeai_test',database:'postgres',port:5432})
  const store=new Store(db,key)
  const server=gateway({store,authorize:async()=>{},secret,resolve,ready:async()=>true,models:()=>[],maxBytes:16384})
  let unlisten:()=>Promise<void>
  let origin:string
  beforeAll(async()=>{
    unlisten=await store.listen()
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const address=server.address()
    if(!address||typeof address==='string')throw Error()
    origin='http://127.0.0.1:'+address.port
  })
  afterAll(async()=>{server.close();await unlisten();await db.end()})
  const api=(s=scope)=>client(s,{origin,secret})
  it('rejects forged requests, nonce replays, scope overrides and excessive payloads',async()=>{
    const path='/v1/models'
    const h=headers(secret,path,scope,'')
    expect((await fetch(origin+path,{headers:h})).status).toBe(200)
    expect((await fetch(origin+path,{headers:h})).status).toBe(403)
    expect((await fetch(origin+path,{headers:headers('x',path,scope,'')})).status).toBe(403)
    await expect(api({...scope,workspaceId:'other'}).models()).rejects.toThrow('403')
    expect((await fetch(origin+'/v1/executions',{method:'POST',headers:headers(secret,'/v1/executions',scope,'x'.repeat(17000)),body:'x'.repeat(17000)})).status).toBe(413)
  })
  it('requires exact reserved request and active ownership, independently of the product signer',async()=>{
    const d=job()
    d.operationKey='zb:edit:first:attempt'
    d.request={...request,clientRequestId:d.id,maxOutputTokens:200,serviceTier:'default'}
    await expect(resolver(db)(scope,d,false)).rejects.toThrow()
    const {clientRequestId,...body}=d.request
    await db.query(`INSERT INTO "AiCreditReservation" VALUES ('r','owner','price','zb:edit:first:attempt','reserved')`)
    await db.query(`INSERT INTO "AiCreditProviderRequest" VALUES ($1,$2,'openai','fixture','r',NULL,now())`,
      [clientRequestId,digest({provider:d.provider,model:d.model,request:body})])
    expect((await checkBinding(db,scope,d)).pricingVersionId).toBe('price')
    await expect(checkBinding(db,{...scope,projectId:'other'},d)).rejects.toThrow()
    await expect(checkBinding(db,scope,{...d,operationKey:'zb:edit:first:other'})).rejects.toThrow()
    await expect(checkBinding(db,scope,{...d,request:{...d.request,user:'changed'}})).rejects.toThrow()
    await db.query(`UPDATE "AiCreditReservation" SET status='settled' WHERE id='r'`)
    await expect(checkBinding(db,scope,d)).rejects.toThrow()
  })
  it('checks the durable Accounts epoch and current revision on every resolution',async()=>{
    const auth={...scope,capability:'chat.respond' as const,sessionHash:'f'.repeat(64),revision:2,expiresAt:Date.now()+60000}
    const d={...job(),model:'gpt-6-luna',request:{...request,schemaName:'ZoeProfessionalAnswerV1'}}
    const epoch=randomUUID()
    await db.query(`INSERT INTO "CodeProject" VALUES ('code',2,'owner',NULL);
      INSERT INTO "BuildProject" VALUES ('first','code','draft')`)
    await db.query(`INSERT INTO "ZoeBuildGenerationAccountAuthority" VALUES ('owner',$1)`,[epoch])
    await db.query(`INSERT INTO "ZoeBuildGenerationSessionAuthority" VALUES ('owner',$1,$2,NULL)`,[epoch,auth.sessionHash])
    vi.stubEnv('OPENAI_API_KEY','fixture-only')
    vi.stubEnv('ZOEBUILD_CONVERSATION_ROUTE','')
    try{
      const resolve=resolver(db)
      expect((await resolve(auth,d,false)).model).toBe(d.model)
      for(const denied of [{revision:1},{expiresAt:0},{projectId:'other'},{userId:'other'},{sessionHash:'other'}])
        await expect(resolve({...auth,...denied},d,false)).rejects.toThrow()
      await db.query('UPDATE "ZoeBuildGenerationAccountAuthority" SET epoch=$1',[randomUUID()])
      await expect(resolve(auth,d,false)).rejects.toThrow()
    }finally{vi.unstubAllEnvs()}
  })
  it('runs the signed conversation path through real policy, adapter and receipt parsing without external access',async()=>{
    const epoch=randomUUID()
    const auth={userId:'speaker',workspaceId:'speaker',projectId:'chat',revision:3,capability:'chat.respond' as const,
      sessionHash:'a'.repeat(64),expiresAt:Date.now()+60000}
    await db.query(`INSERT INTO "CodeProject" VALUES ('chat-code',3,'speaker',NULL);
      INSERT INTO "BuildProject" VALUES ('chat','chat-code','draft')`)
    await db.query(`INSERT INTO "ZoeBuildGenerationAccountAuthority" VALUES ('speaker',$1)`,[epoch])
    await db.query(`INSERT INTO "ZoeBuildGenerationSessionAuthority" VALUES ('speaker',$1,$2,NULL)`,[epoch,auth.sessionHash])
    const resolve=resolver(db)
    const real=gateway({store,secret,models,resolve,authorize:s=>authorizeProject(db,s),ready:async()=>true,maxBytes:16384})
    real.listen(0,'127.0.0.1')
    await once(real,'listening')
    const a=real.address()
    if(!a||typeof a==='string')throw Error()
    const endpoint='http://127.0.0.1:'+a.port
    const transport=fetch
    const model='gpt-6-luna'
    const id='zb-'+randomUUID()
    const provider=vi.fn(async()=>Response.json({id:'resp_fixture',model,status:'completed',
      output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'{"ok":true}'}]}],
      usage:{input_tokens:30,output_tokens:12,total_tokens:42}}))
    vi.stubGlobal('fetch',(url:string,init:RequestInit)=>{
      if(url.startsWith(endpoint+'/'))return transport(url,init)
      if(url==='https://api.openai.com/v1/responses'&&init.method==='POST')return provider()
      throw Error('Egress forbidden')
    })
    vi.stubEnv('OPENAI_API_KEY','fixture-only')
    vi.stubEnv('ZOEBUILD_CONVERSATION_ROUTE','')
    vi.stubEnv('ZOEAI_INTERNAL_URL',endpoint)
    vi.stubEnv('ZOEAI_BUILD_SECRET',secret)
    try{
      const chat=remoteTransport('openai',model,auth)
      const result=chat.generateJsonText({...request,schemaName:'ZoeProfessionalAnswerV1',clientRequestId:id})
      await vi.waitFor(async()=>expect((await store.status(id,auth)).state).toBe('pending'))
      await step(store,'interactive',resolve)
      expect(await result).toMatchObject({text:'{"ok":true}',metadata:{providerResponseId:'resp_fixture',model}})
      const answer=client(auth).converse({schemaName:'ZoeProfessionalAnswerV1',facts:{projectFileEvidence:false},
        context:{instruction:'Tell me'},responseJsonSchema:{type:'object'}})
      await vi.waitFor(async()=>expect(await step(store,'interactive',resolve)).toBe(true))
      expect(await answer).toMatchObject({text:'{"ok":true}'})
      expect(provider).toHaveBeenCalledTimes(2)
      await db.query(`UPDATE "ZoeBuildGenerationSessionAuthority" SET "revokedAt"=now() WHERE "userId"='speaker'`)
      await expect(client(auth).events(id).next()).rejects.toThrow('403')
      await expect(chat.generateJsonText({...request,schemaName:'ZoeProfessionalAnswerV1'})).rejects.toThrow('403')
      expect(provider).toHaveBeenCalledTimes(2)
    }finally{real.close();vi.unstubAllGlobals();vi.unstubAllEnvs()}
  },15000)
  it('binds media to the funded job, transports multiple encrypted chunks and preserves usage once',async()=>{
    const jobId=randomUUID(),model=ZOE_OPENAI_IMAGE_MODEL
    const owner={...scope,projectId:'images',capability:'media.image.generate' as const}
    const input={kind:'image',prompt:'a landscape',quality:'low',background:'opaque',aspectRatio:'1:1'} as const
    const d={id:'zb-'+jobId,model,provider:'openai',media:{action:'start' as const,jobId,input}}
    const resolve=resolver(db)
    const png=Buffer.alloc(300000,41)
    Buffer.from('89504e470d0a1a0a0000000d49484452','hex').copy(png)
    png.writeUInt32BE(1024,16)
    png.writeUInt32BE(1024,20)
    const usage={input_tokens:20,output_tokens:500}
    const transport=fetch
    const provider=vi.fn(async()=>Response.json({data:[{b64_json:png.toString('base64')}],usage},{headers:{'x-request-id':'image-proof'}}))
    vi.stubGlobal('fetch',(url:string,init:RequestInit)=>{
      if(url.startsWith(origin+'/'))return transport(url,init)
      if(url==='https://api.openai.com/v1/images/generations')return provider()
      throw Error('Egress forbidden')
    })
    vi.stubEnv('ZOEAI_IMAGE_ENABLED','1')
    vi.stubEnv('OPENAI_API_KEY','fixture-only')
    vi.stubEnv('ZOEAI_INTERNAL_URL',origin)
    vi.stubEnv('ZOEAI_BUILD_SECRET',secret)
    try{
      await db.query(`INSERT INTO "CodeProject" VALUES ('img',1,'owner',NULL);
        INSERT INTO "BuildProject" VALUES ('images','img','draft');
        INSERT INTO "AiCreditReservation" VALUES ('img','owner','price','zb:image','reserved')`)
      await expect(resolve(owner,d,false)).rejects.toThrow()
      await db.query(`INSERT INTO "BuildMediaGenerationJob"(id,"ownerId","buildProjectId","modelId","providerId","requestSha256",state,"creditReservationId",funding)
        VALUES ($1,'owner','images',$2,'openai',$3,'dispatching','img','credit-metered')`,
        [jobId,model,mediaGenerationFingerprint({...input,requestId:jobId},model)])
      await expect(resolve({...owner,userId:'intruder'},d,false)).rejects.toThrow()
      await expect(resolve(owner,{...d,media:{...d.media,input:{...input,quality:'high'}}},false)).rejects.toThrow()
      const refInput={...input,referenceAssetId:'asset_'+jobId.replaceAll('-','')}
      const ref={...d,media:{...d.media,input:refInput,reference:{mimeType:'image/png' as const,data:png.toString('base64')}}}
      await db.query('UPDATE "BuildMediaGenerationJob" SET "requestSha256"=$1 WHERE id=$2',
        [mediaGenerationFingerprint({...refInput,requestId:jobId},model),jobId])
      await expect(resolve(owner,ref,false)).rejects.toThrow()
      await db.query(`INSERT INTO "BuildMediaAsset" VALUES ($1,'owner','images','image/png',$2,$3,'ready','private','image',NULL)`,
        [refInput.referenceAssetId,png.length,createHash('sha256').update(png).digest('hex')])
      expect((await resolve(owner,ref,false)).model).toBe(model)
      await db.query(`UPDATE "BuildMediaAsset" SET "trashedAt"=now() WHERE id=$1`,[refInput.referenceAssetId])
      await expect(resolve(owner,ref,false)).rejects.toThrow()
      await db.query('UPDATE "BuildMediaGenerationJob" SET "requestSha256"=$1 WHERE id=$2',
        [mediaGenerationFingerprint({...input,requestId:jobId},model),jobId])
      const product=imageClient({jobId,buildProjectId:'images',ownerId:'owner'})
      const delivery=product.start(input)
      await vi.waitFor(async()=>expect((await store.status(d.id,owner)).state).toBe('pending'))
      expect((await resolve(owner,d,false)).model).toBe(model)
      await step(store,'media-generation',resolve)
      const result=await delivery
      expect(result).toMatchObject({state:'completed',usage,providerEvidence:{responseId:'image-proof'}})
      expect(result.state==='completed'&&png.equals(result.media.bytes)).toBe(true)
      expect((await store.frames(d.id,owner,0)).map(f=>f.frame.kind)).toEqual(['bytes','bytes','media'])
      await store.submit(owner,d)
      expect(await step(store,'media-generation',resolve)).toBe(false)
      expect(provider).toHaveBeenCalledTimes(1)
      await db.query(`UPDATE "AiCreditReservation" SET status='settled' WHERE id='img'`)
      await expect(resolve(owner,d,false)).rejects.toThrow()
    }finally{vi.unstubAllGlobals();vi.unstubAllEnvs()}
  },15000)
  it('polls only under the active video lease and waits for the durable download checkpoint',async()=>{
    const model=ZOE_GEMINI_VIDEO_MODEL,jobId=randomUUID(),leaseId=randomUUID()
    const providerJobId='v1_fixture'
    const owner={...scope,projectId:'videos',capability:'media.video.poll' as const}
    const request={kind:'video',prompt:'snow',aspectRatio:'16:9',durationSeconds:5,resolution:'360p'} as const
    const video=Buffer.from('000000106674797069736f6d00000000','hex')
    const transport=fetch
    const provider=vi.fn(async()=>Response.json({id:providerJobId,model,object:'interaction',status:'completed',
      steps:[{type:'model_output',content:[{type:'video',mime_type:'video/mp4',data:video.toString('base64')}]}],usage:{tokens:40}}))
    vi.stubGlobal('fetch',(url:string,init:RequestInit)=>{
      if(url.startsWith(origin+'/'))return transport(url,init)
      if(url==='https://generativelanguage.googleapis.com/v1beta/interactions/'+providerJobId&&init.method==='GET')return provider()
      throw Error('Egress forbidden')
    })
    vi.stubEnv('ZOEAI_VIDEO_ENABLED','1')
    vi.stubEnv('GEMINI_API_KEY','fixture-only')
    vi.stubEnv('ZOEAI_INTERNAL_URL',origin)
    vi.stubEnv('ZOEAI_BUILD_SECRET',secret)
    try{
      await db.query(`INSERT INTO "CodeProject" VALUES ('vid',1,'owner',NULL);
        INSERT INTO "BuildProject" VALUES ('videos','vid','draft');
        INSERT INTO "AiCreditReservation" VALUES ('vid','owner','price','zb:video','reserved')`)
      await db.query(`INSERT INTO "BuildMediaGenerationJob"(id,"ownerId","buildProjectId","modelId","providerId","requestSha256",state,"creditReservationId",funding,"providerJobId","pollLeaseId","pollLeaseUntil")
        VALUES ($1,'owner','videos',$2,'gemini',$3,'pending','vid','credit-metered',$4,$5,now()+interval '60 seconds')`,
        [jobId,model,videoGenerationFingerprint({...request,requestId:jobId},model),providerJobId,leaseId])
      const resolve=resolver(db)
      const d={id:'zb-'+randomUUID(),model,provider:'gemini',media:{action:'poll' as const,providerJobId,jobId}}
      await expect(resolve(owner,d,false)).rejects.toThrow()
      const product=videoClient({ownerId:'owner',buildProjectId:'videos',jobId})
      const checkpoint=vi.fn(async()=>{
        await db.query(`UPDATE "BuildMediaGenerationJob" SET "videoImportStage"='downloading' WHERE id=$1 AND "pollLeaseId"=$2`,[jobId,leaseId])
      })
      const delivery=product.poll!(providerJobId,undefined,checkpoint,leaseId)
      await vi.waitFor(async()=>expect((await store.status('zb-'+leaseId,owner)).state).toBe('pending'))
      await step(store,'media-generation',resolve)
      const result=await delivery
      expect(result.state==='completed'&&video.equals(result.media.bytes)).toBe(true)
      expect(checkpoint).toHaveBeenCalledOnce()
      expect(provider).toHaveBeenCalledOnce()
    }finally{vi.unstubAllGlobals();vi.unstubAllEnvs()}
  },15000)
  // Reuse the real entry point and the private socket fixture for all process tests.
  async function reservePort(){
    const probe=createServer().listen(0,'127.0.0.1')
    await once(probe,'listening')
    const address=probe.address()
    if(!address||typeof address==='string')throw Error('fixture address')
    return {port:address.port,probe}
  }
  const releasePort=({probe}:Awaited<ReturnType<typeof reservePort>>)=>new Promise<void>(done=>probe.close(()=>done()))
  const startService=(role:'gateway'|'worker',port:number)=>spawn(process.execPath,['--import','tsx','src/main.ts'],{
    env:{PATH:process.env.PATH,NODE_ENV:'test',ZOEAI_ROLE:role,ZOEAI_LANES:'verification',
      ZOEAI_DATABASE_URL:'postgresql://zoeai_test@localhost/postgres?host='+encodeURIComponent(host!),
      ZOEAI_BUILD_SECRET:secret,ZOEAI_DATA_KEY:key.toString('hex'),ZOEAI_PORT:String(port)},
    stdio:['ignore','ignore','inherit']})
  async function stopService(child:ReturnType<typeof startService>,signal:'SIGTERM'|'SIGKILL'){
    if(child.exitCode!==null||child.signalCode!==null)return [child.exitCode,child.signalCode]
    const exit=once(child,'exit')
    child.kill(signal)
    return await exit
  }
  const waitReady=(endpoint:string)=>vi.waitFor(async()=>expect((await fetch(endpoint+'/health/ready',{signal:AbortSignal.timeout(1000)})).status).toBe(200),{timeout:15000})
  it('starts and drains independent gateway and worker processes against the migrated database',async()=>{
    const [a,b]=await Promise.all([reservePort(),reservePort()])
    await Promise.all([a,b].map(releasePort))
    const children=[startService('gateway',a.port),startService('worker',b.port)]
    try{
      await Promise.all([a,b].map(({port})=>waitReady('http://127.0.0.1:'+port)))
    }finally{
      const results=await Promise.all(children.map(child=>stopService(child,'SIGTERM')))
      expect(results.map(result=>result[0])).toEqual([0,0])
    }
  },40000)
  it.each(['working','proposal-ready','model-outcome','graceful-drain'] as const)('handles gateway process shutdown at the %s boundary without replaying a callback',async boundary=>{
    const id=randomUUID(),actor='restart-'+id,projectId='project-'+id,codeId='code-'+id,epoch=randomUUID(),sessionHash=randomBytes(32).toString('hex')
    await db.query('INSERT INTO "CodeProject" VALUES ($1,2,$2,NULL)',[codeId,actor])
    await db.query(`INSERT INTO "BuildProject" VALUES ($1,$2,'draft')`,[projectId,codeId])
    await db.query('INSERT INTO "ZoeBuildGenerationAccountAuthority" VALUES ($1,$2)',[actor,epoch])
    await db.query('INSERT INTO "ZoeBuildGenerationSessionAuthority" VALUES ($1,$2,$3,NULL)',[actor,epoch,sessionHash])
    const s:Scope={userId:actor,workspaceId:actor,projectId,revision:2,sessionHash,expiresAt:Date.now()+180000,capability:'website.edit'}
    const authority={scope:s,check:()=>authorizeProject(db,s)}
    const reservation=await reservePort()
    await releasePort(reservation)
    const config={secret,origin:'http://127.0.0.1:'+reservation.port}
    let child=startService('gateway',reservation.port),restarted=false
    const replace=async()=>{
      expect(restarted).toBe(false)
      restarted=true
      expect((await stopService(child,'SIGKILL'))[1]).toBe('SIGKILL')
      child=startService('gateway',reservation.port)
      await waitReady(config.origin)
    }
    let saved:ZoeAgentCheckpointState|undefined
    const steps:number[]=[]
    // Only the gateway is killed. This fixture retains the product callback's
    // snapshot; encrypted product persistence and financial settlement are
    // tested separately. No external provider or production credentials exist.
    const checkpoint=vi.fn(async(state:ZoeAgentCheckpointState)=>{
      saved=structuredClone(state)
      if(!restarted&&state.nextStep>0&&state.phase===boundary)await replace()
    })
    const generate=vi.fn(async(_request:unknown,step:number)=>{
      steps.push(step)
      if(boundary==='model-outcome'&&!restarted)await replace()
      if(boundary==='graceful-drain'&&step===0){
        child.kill('SIGTERM')
        // The original callback is still outstanding. The listener must remain
        // available to admitted continuations and report unready to routing.
        await vi.waitFor(async()=>expect((await fetch(config.origin+'/health/ready',{signal:AbortSignal.timeout(1000)})).status).toBe(503),{timeout:5000})
        const other=vi.fn(async()=>projectStep(0))
        await expect(runWorkflow(authority,'project',{...projectFixture(),generate:other},config)).rejects.toMatchObject({message:'ZOEAI_WORKFLOW_UNAVAILABLE'})
        expect(other).not.toHaveBeenCalled()
      }
      return projectStep(step)
    })
    const data={...projectFixture(),checkpoint,generate}
    try{
      await waitReady(config.origin)
      if(boundary==='graceful-drain'){
        const exited=once(child,'exit')
        const result=await runWorkflow(authority,'project',data,config)
        expect(result).toMatchObject({kind:'done'})
        if(result.kind!=='done')throw Error('Expected drained proposal')
        expect(JSON.parse((result.value as {text:string}).text)).toMatchObject({summary:'Ready',edits:[{path:'landing.html'}]})
        expect(saved?.phase).toBe('proposal-ready')
        expect(steps).toEqual([0,1])
        expect(await exited).toEqual([0,null])
        return
      }
      await expect(runWorkflow(authority,'project',data,config)).rejects.toMatchObject({message:'ZOEAI_WORKFLOW_UNAVAILABLE',checkpointReplyLost:boundary!=='model-outcome'})
      expect(restarted).toBe(true)
      expect(saved?.phase).toBe(boundary==='proposal-ready'?'proposal-ready':'working')
      expect(saved?.nextStep).toBe(boundary==='proposal-ready'?2:boundary==='working'?1:0)
      expect(steps).toEqual(boundary==='proposal-ready'?[0,1]:[0])
      if(boundary==='model-outcome')return // Requires product/ledger reconciliation; never retry automatically here.
      const result=await runWorkflow(authority,'project',{...data,restoreCheckpoint:saved,resumeCheckpoint:true},config)
      expect(result).toMatchObject({kind:'done'})
      if(result.kind!=='done')throw Error('Expected recovered proposal')
      expect(JSON.parse((result.value as {text:string}).text)).toMatchObject({summary:'Ready',edits:[{path:'landing.html'}]})
      expect(steps).toEqual([0,1])
    }finally{await stopService(child,'SIGKILL')}
  },90000)
  it('propagates cancellation to a running provider and never redispatches it',async()=>{
    const d=job()
    await store.submit(scope,d)
    const invoked=vi.fn()
    const run=step(store,'live-edit',async()=>({...metadata,async generateJsonText(r){
      invoked()
      await once(r.signal!,'abort')
      throw Error('cancelled')
    }}))
    await vi.waitFor(()=>expect(invoked).toHaveBeenCalledOnce())
    await api().cancel(d.id)
    await run
    expect((await api().status(d.id)).state).toBe('cancelled')
    await store.submit(scope,d)
    expect(await store.claim('live-edit')).toBeUndefined()
  })
  it('delivers ordered frames, resumes, rejects cross-tenant reads and runs exactly once',async()=>{
    const d=job()
    const progress:string[]=[]
    const run=api().run(d,{...request,onReasoningSummaryDelta:s=>{progress.push(s)},onCommentaryMessage:m=>{progress.push(m.text)}})
    await vi.waitFor(async()=>expect((await store.status(d.id,scope)).state).toBe('pending'))
    const raw=await db.query('SELECT * FROM "ZoeAiAttempt" WHERE id=$1',[d.id])
    expect(JSON.stringify(raw.rows)).not.toContain(request.user)
    const restarted=new Store(db,key)
    expect((await Promise.all([step(store,'live-edit',resolve),step(restarted,'live-edit',resolve)])).filter(Boolean)).toHaveLength(1)
    expect(await run).toEqual(output)
    expect(progress).toEqual(['progress','working'])
    const resumed=[]
    for await(const e of api().events(d.id,1))resumed.push(e.frame.kind)
    expect(resumed).toEqual(['commentary','result'])
    expect(await api().run(d,request)).toEqual(output)
    expect(await store.claim('live-edit')).toBeUndefined()
    for(const altered of [{projectId:'different'},{userId:'other',workspaceId:'other'},{capability:'email.design' as const}]){
      await expect(api({...scope,...altered}).status(d.id)).rejects.toThrow('404')
      await expect(api({...scope,...altered}).cancel(d.id)).rejects.toThrow('404')
      await expect(api({...scope,...altered}).events(d.id).next()).rejects.toThrow('404')
    }
    await expect(store.submit(scope,{...d,model:'other'})).rejects.toThrow()
  })
  it.each(['network','body','pending'] as const)('reattaches to an exact committed admission after losing the %s response',async mode=>{
    const d=job(),nativeFetch=globalThis.fetch
    const invoked=vi.fn(),paths:string[]=[]
    const finish=async()=>expect(await step(store,'live-edit',async()=>({...metadata,async generateJsonText(){invoked();return output}}))).toBe(true)
    const spy=vi.spyOn(globalThis,'fetch').mockImplementation(async(url,init)=>{
      const path=new URL(String(url)).pathname
      paths.push(path)
      if(mode==='pending'&&path.endsWith('/events'))await finish()
      const response=await nativeFetch(url,init)
      if(path==='/v1/executions'){
        expect(response.status).toBe(202)
        await response.body?.cancel()
        // The provider finishes before the client learns whether admission
        // committed. Read the original durable frames, not a second dispatch.
        if(mode!=='pending')await finish()
        if(mode!=='body')throw new TypeError('admission connection lost')
        return new Response('{',{status:202})
      }
      return response
    })
    try{
      const frames=[]
      for await(const frame of api().execute(d))frames.push(frame)
      expect(frames).toEqual([{kind:'result',output}])
      expect(invoked).toHaveBeenCalledOnce()
      expect(paths).toEqual(['/v1/executions','/v1/executions/'+d.id,'/v1/executions/'+d.id+'/events'])
      expect(await store.claim('live-edit')).toBeUndefined()
    }finally{spy.mockRestore()}
  })
  it.each(['missing','conflict','refusal','cross-scope'] as const)('does not attach or replay on %s admission',async mode=>{
    const d=job(),nativeFetch=globalThis.fetch
    const retainedScope=mode==='cross-scope'?{...scope,projectId:'other'}:scope
    if(mode!=='missing')await store.submit(retainedScope,mode==='cross-scope'?d:{...d,request:{...request,user:'other request'}})
    const paths:string[]=[]
    const spy=vi.spyOn(globalThis,'fetch').mockImplementation(async(url,init)=>{
      const path=new URL(String(url)).pathname
      paths.push(path)
      if(path==='/v1/executions'&&mode!=='refusal')throw new TypeError('admission connection lost')
      return nativeFetch(url,init)
    })
    try{
      await expect(api().run(d,request)).rejects.toThrow(mode==='refusal'?'ZOEAI_REQUEST_FAILED_409':'admission connection lost')
      expect(paths).toEqual(mode==='refusal'?['/v1/executions']:['/v1/executions','/v1/executions/'+d.id])
      if(mode!=='missing')expect((await store.status(d.id,retainedScope)).state).toBe('pending')
    }finally{
      spy.mockRestore()
      if(mode!=='missing')await store.status(d.id,retainedScope,true)
    }
  })
  it('reconstructs typed terminal receipts without replaying partial content',async()=>{
    const d=job()
    await store.submit(scope,d)
    await step(store,'live-edit',async()=>({...metadata,async generateJsonText(){
      throw new AiJsonIncompleteResponseError({metadata:output.metadata},'max_output_tokens')
    }}))
    await expect(api().run(d,request)).rejects.toBeInstanceOf(AiJsonIncompleteResponseError)
  })
  it('holds an unknown outcome after termination, cancels queued work, and isolates lanes',async()=>{
    const a=job(),b=job()
    await store.submit(scope,a)
    await store.submit({...scope,capability:'email.design'},b)
    expect((await store.claim('live-edit'))?.dispatch.id).toBe(a.id)
    await db.query(`UPDATE "ZoeAiAttempt" SET deadline=now()-interval '1 minute' WHERE id=$1`,[a.id])
    const startRecovery=performance.now()
    await store.maintain()
    process.stdout.write(JSON.stringify({expiredSweepMs:performance.now()-startRecovery})+'\n')
    await store.submit(scope,a)
    expect(await store.claim('live-edit')).toBeUndefined()
    expect((await api().status(a.id)).state).toBe('interrupted')
    expect((await api({...scope,capability:'email.design'}).cancel(b.id)).state).toBe('cancelled')
    expect(await store.claim('interactive')).toBeUndefined()
  })
  it('enforces provider saturation across independent lanes and prioritizes waiting tenants',async()=>{
    const a=job(),b=job(),c=job(),other={...scope,userId:'two',workspaceId:'two'}
    await store.submit(scope,a)
    await store.submit(scope,b)
    await store.submit(other,c)
    vi.stubEnv('ZOEAI_OPENAI_PARALLEL','1')
    try{
      expect((await store.claim('live-edit'))?.dispatch.id).toBe(a.id)
      expect(await store.claim('live-edit')).toBeUndefined()
      vi.stubEnv('ZOEAI_OPENAI_PARALLEL','2')
      expect((await store.claim('live-edit'))?.dispatch.id).toBe(c.id)
      await store.append(a.id,{kind:'result',output})
      await store.append(c.id,{kind:'result',output})
      await api().cancel(b.id)
    }finally{vi.unstubAllEnvs()}
  })
  it('protects foreground provider capacity across background lanes and cancelling attempts',async()=>{
    const build={...scope,capability:'application.generate' as const}
    const research={...scope,capability:'research.web.search' as const}
    const mail={...scope,capability:'email.design' as const}
    const a=job(),b=job(),c=job(),d=job(),e=job(),f=job(),g={...job(),provider:'deepseek'}
    const fixtures=[{d:a,s:build},{d:b,s:research},{d:c,s:build},{d:d,s:mail},{d:e,s:scope},{d:f,s:mail},{d:g,s:research}]
    vi.stubEnv('ZOEAI_OPENAI_PARALLEL','4')
    try{
      await store.submit(build,a)
      await store.submit(research,b)
      // Different background lanes share a single provider ceiling.
      expect((await store.claim('application-generation'))?.dispatch.id).toBe(a.id)
      expect((await store.claim('research'))?.dispatch.id).toBe(b.id)
      await store.submit(build,c)
      expect(await store.claim('application-generation')).toBeUndefined()
      expect((await store.status(a.id,build,true)).state).toBe('cancelling')
      expect(await store.claim('application-generation')).toBeUndefined()
      // Other providers are independent; Mail and live edit can both start
      // without waiting for either background call to return.
      await store.submit(research,g)
      expect((await store.claim('research'))?.dispatch.id).toBe(g.id)
      await store.submit(mail,d)
      await store.submit(scope,e)
      const foreground=await Promise.all([store.claim('interactive'),store.claim('live-edit')])
      // The provider try-lock can make a simultaneous claim defer once.
      expect((foreground[0]??await store.claim('interactive'))?.dispatch.id).toBe(d.id)
      expect((foreground[1]??await store.claim('live-edit'))?.dispatch.id).toBe(e.id)
      await store.submit(mail,f)
      expect(await store.claim('interactive')).toBeUndefined()
      expect(await store.claim('application-generation')).toBeUndefined()
      await store.append(a.id,{kind:'failed',code:'FIXTURE_CANCELLED'})
      expect((await store.claim('application-generation'))?.dispatch.id).toBe(c.id)
      expect(await store.claim('interactive')).toBeUndefined()
      await store.append(d.id,{kind:'result',output})
      expect((await store.claim('interactive'))?.dispatch.id).toBe(f.id)
    }finally{
      for(const {d,s} of fixtures){
        const status=await store.status(d.id,s,true).catch(()=>undefined)
        if(status?.state==='cancelling')await store.append(d.id,{kind:'failed',code:'FIXTURE_CLEANUP'})
      }
      vi.unstubAllEnvs()
    }
  })
  it.each([1,2,3])('preserves a background slot at provider capacity %i',async(total)=>{
    const build={...scope,capability:'application.generate' as const}
    const mail={...scope,capability:'email.design' as const}
    const jobs=Array.from({length:total},()=>job()),interactive=job()
    vi.stubEnv('ZOEAI_OPENAI_PARALLEL',String(total))
    try{
      for(const d of jobs)await store.submit(build,d)
      let claimed=0
      for(let i=0;i<total;i++)if(await store.claim('application-generation'))claimed++
      expect(claimed).toBe(total===1?1:total-1)
      await store.submit(mail,interactive)
      expect((await store.claim('interactive'))?.dispatch.id).toBe(total===1?undefined:interactive.id)
    }finally{
      for(const [d,s] of [...jobs.map(d=>[d,build] as const),[interactive,mail] as const]){
        const status=await store.status(d.id,s,true).catch(()=>undefined)
        if(status?.state==='cancelling')await store.append(d.id,{kind:'failed',code:'FIXTURE_CLEANUP'})
      }
      vi.unstubAllEnvs()
    }
  })
  it('wakes only affected waiting lanes when a terminal frame releases capacity',async()=>{
    const running=job(),sameLane={...job(),provider:'deepseek'},mailJob=job(),unrelated={...job(),provider:'deepseek'}
    const mail={...scope,capability:'email.design' as const},research={...scope,capability:'research.web.search' as const}
    vi.stubEnv('ZOEAI_LIVE_EDIT_PARALLEL','1')
    vi.stubEnv('ZOEAI_OPENAI_PARALLEL','1')
    const receiver=new Store(db,key)
    let unlisten:(()=>Promise<void>)|undefined
    try{
      await store.submit(scope,running)
      expect((await store.claim('live-edit'))?.dispatch.id).toBe(running.id)
      await store.submit(scope,sameLane)
      await store.submit(mail,mailJob)
      await store.submit(research,unrelated)
      expect(await store.claim('live-edit')).toBeUndefined()
      expect(await store.claim('interactive')).toBeUndefined()
      // Subscribe after enqueue: only terminal capacity release can wake us.
      unlisten=await receiver.listen('zoeai_queue')
      const beforeLive=receiver.revision('live-edit'),beforeMail=receiver.revision('interactive')
      const beforeResearch=receiver.revision('research')
      const wakeLive=receiver.waitForWork('live-edit',beforeLive)
      const wakeMail=receiver.waitForWork('interactive',beforeMail)
      await store.append(running.id,{kind:'summary',delta:'progress'})
      await store.append(running.id,{kind:'result',output})
      await Promise.all([wakeLive,wakeMail])
      // A fallback poll is not evidence of a notification.
      expect(receiver.revision('live-edit')).toBe(beforeLive+1)
      expect(receiver.revision('interactive')).toBe(beforeMail+1)
      expect(receiver.revision('research')).toBe(beforeResearch)
      expect((await store.claim('interactive'))?.dispatch.id).toBe(mailJob.id)
      expect((await store.claim('live-edit'))?.dispatch.id).toBe(sameLane.id)
      await store.append(mailJob.id,{kind:'result',output})
      await store.append(sameLane.id,{kind:'result',output})
    }finally{
      if(unlisten)await unlisten()
      await store.status(unrelated.id,research,true).catch(()=>{})
      vi.unstubAllEnvs()
    }
  },10000)
  it('wakes a separate idle worker on enqueue and drains its completed result',async()=>{
    const receiver=new Store(db,key)
    const unlisten=await receiver.listen('zoeai_queue')
    const stop=new AbortController()
    const active=work(receiver,'live-edit',resolve,stop.signal)
    try{
      const before=receiver.revision('live-edit')
      expect(await api().run(job(),request)).toEqual(output)
      expect(receiver.revision('live-edit')).toBeGreaterThan(before)
    }finally{
      stop.abort()
      await active
      await unlisten()
    }
  },10000)
  it('keeps interactive Mail available while the Build application lane is full',async()=>{
    const build={...scope,capability:'application.generate' as const}
    const mail={...scope,capability:'email.design' as const}
    const a=job(),b=job()
    vi.stubEnv('ZOEAI_APPLICATION_GENERATION_CAPACITY','1')
    try{
      await store.submit(build,a)
      expect((await store.claim('application-generation'))?.dispatch.id).toBe(a.id)
      await expect(store.submit(build,job())).rejects.toMatchObject({status:429})
      await store.submit(mail,b)
      await step(store,'interactive',resolve)
      expect((await api(mail).status(b.id)).state).toBe('completed')
      expect((await api(build).status(a.id)).state).toBe('running')
      await store.append(a.id,{kind:'result',output})
    }finally{vi.unstubAllEnvs()}
  })
  it('expires replay bodies while keeping the single-dispatch identity',async()=>{
    const d=job()
    await store.submit(scope,d)
    await step(store,'live-edit',resolve)
    await db.query(`UPDATE "ZoeAiAttempt" SET finished=now()-interval '25 hours' WHERE id=$1`,[d.id])
    await store.maintain()
    expect(await store.frames(d.id,scope,0)).toHaveLength(0)
    await store.submit(scope,d)
    expect(await store.claim('live-edit')).toBeUndefined()
    expect((await store.status(d.id,scope)).state).toBe('completed')
  })
  it('measures pooled HTTP, submission and first durable stream event with a fake adapter',async()=>{
    const http:number[]=[],submit:number[]=[],relay:number[]=[],admit:number[]=[]
    for(let i=0;i<60;i++){
      const d=job()
      const start=performance.now()
      await api().models()
      const sent=performance.now()
      const path='/v1/executions'
      const body=JSON.stringify({...d,request:{...request,user:'a'.repeat(4096)}})
      const admitted=await fetch(origin+path,{method:'POST',headers:headers(secret,path,scope,body),body})
      const {gatewayMs}=await admitted.json()
      if(i>=10)admit.push(gatewayMs)
      const queued=performance.now()
      await store.claim('live-edit')
      const receiving=api().events(d.id)
      const pending=receiving.next()
      const first=performance.now()
      await store.append(d.id,{kind:'result',output})
      expect((await pending).value?.cursor).toBe(1)
      await receiving.return(undefined)
      if(i>=10){http.push(sent-start);submit.push(queued-sent);relay.push(performance.now()-first)}
    }
    const p95=(a:number[])=>a.sort((a,b)=>a-b)[47]
    process.stdout.write(JSON.stringify({p95ms:{http:p95(http),gateway:p95(admit),submit:p95(submit),relay:p95(relay)}})+'\n')
  },30000)
  it('requires current workspace grants, ownership, scope and Accounts for every operation',async()=>{
    const epoch=randomUUID(),sessionHash='a'.repeat(64)
    await db.query(`INSERT INTO "PlatformBusiness" VALUES ('co','boss');
      INSERT INTO "CodeProject" VALUES ('workspace-code',7,'boss',NULL);
      INSERT INTO "BuildProject" VALUES ('shared','workspace-code','draft');
      INSERT INTO "PlatformBusinessResource" VALUES ('co','project','shared');
      INSERT INTO "MailTenant" VALUES ('co','boss',true);
      INSERT INTO "MailProject" VALUES ('co','shared');
      INSERT INTO "PlatformBusinessMember" VALUES ('co','boss','owner',NULL),('co','admin','admin',NULL),
        ('co','writer','member',NULL),('co','limited','member',NULL),('co','removed','member',now());
      INSERT INTO "PlatformBusinessPermission" VALUES ('co','boss','workspace','co','mail.studio'),
        ('co','boss','workspace','co','mail.open'),('co','writer','project','shared','project.edit'),
        ('co','admin','project','shared','project.read'),('co','removed','project','shared','project.edit')`)
    await db.query(`INSERT INTO "ZoeBuildGenerationAccountAuthority" SELECT "userId",$1 FROM "PlatformBusinessMember"`,[epoch])
    await db.query(`INSERT INTO "ZoeBuildGenerationSessionAuthority" SELECT "userId",$1,$2,NULL FROM "PlatformBusinessMember"`,[epoch,sessionHash])
    const shared={...scope,projectId:'shared',userId:'writer',workspaceId:'co',sessionHash,revision:7,expiresAt:Date.now()+60000}
    const mail={...shared,userId:'boss',epoch,capability:'email.design' as const,mailRequestId:'req'}
    await authorizeProject(db,shared)
    await authorizeProject(db,mail)
    await authorizeProject(db,{...shared,userId:'admin',capability:'chat.respond'})
    for(const change of [{userId:'admin'},{userId:'limited'},{userId:'removed'},{projectId:'first'},{sessionHash:'x'},
      {workspaceId:'elsewhere'},{revision:6},{expiresAt:1},{capability:'chat.respond' as const}])
      await expect(authorizeProject(db,{...shared,...change})).rejects.toThrow()
    await expect(authorizeProject(db,{...mail,userId:'writer'})).rejects.toThrow()
    const service=gateway({store,secret,models,resolve,authorize:s=>authorizeProject(db,s),ready:async()=>true,maxBytes:16384})
    service.listen(0,'127.0.0.1')
    await once(service,'listening')
    const addr=service.address()
    if(!addr||typeof addr==='string')throw Error()
    const caller=client(shared,{origin:'http://127.0.0.1:'+addr.port,secret})
    const task=job()
    try{
      // Exercise authenticated workflow turns as well as child dispatches.
      // These are gateway journeys, not a grant of product-side edit rights.
      const config={origin:'http://127.0.0.1:'+addr.port,secret}
      const read={...shared,userId:'admin',capability:'chat.respond' as const}
      const readGenerate=vi.fn(async()=>({intent:'answer'}))
      const authority={scope:shared,check:async()=>{}}
      const data=projectFixture()
      data.project.sourceVersion=shared.revision
      expect(await runWorkflow({scope:read,check:async()=>{}},'classification',{generate:readGenerate},config))
        .toEqual({kind:'done',value:{intent:'answer'}})
      expect(readGenerate).toHaveBeenCalledOnce()
      const generation=vi.fn(async(_r:unknown,step:number)=>projectStep(step))
      expect((await runWorkflow(authority,'project',{...data,generate:generation},config)).kind).toBe('done')
      expect(generation).toHaveBeenCalledTimes(2)
      const denied=vi.fn(async()=>projectStep(0))
      await expect(runWorkflow({scope:{...shared,userId:'admin'},check:async()=>{}},'project',{...data,generate:denied},config))
        .rejects.toMatchObject({message:'ZOEAI_WORKFLOW_UNAVAILABLE',checkpointReplyLost:false})
      expect(denied).not.toHaveBeenCalled()
      const mailInput={title:'Shop',input:{projectId:'shared',requestId:'req',prompt:'new',media:[]},
        generate:vi.fn(async()=>({text:'{"subject":"Hi"}'}))}
      expect(await runWorkflow({scope:mail,check:async()=>{}},'mail',mailInput,config)).toEqual({kind:'done',value:{subject:'Hi'}})
      await db.query(`UPDATE "MailTenant" SET enabled=false WHERE id='co'`)
      await expect(authorizeProject(db,mail)).rejects.toThrow()
      await expect(runWorkflow({scope:mail,check:async()=>{}},'mail',mailInput,config)).rejects.toThrow('UNAVAILABLE')
      expect(mailInput.generate).toHaveBeenCalledOnce()
      const revokeDuringTurn=vi.fn(async()=>{
        await db.query(`DELETE FROM "PlatformBusinessPermission" WHERE "businessId"='co' AND "userId"='writer' AND permission='project.edit'`)
        return projectStep(0)
      })
      try{
        await expect(runWorkflow(authority,'project',{...data,generate:revokeDuringTurn},config))
          .rejects.toMatchObject({message:'ZOEAI_WORKFLOW_UNAVAILABLE',checkpointReplyLost:false})
        expect(revokeDuringTurn).toHaveBeenCalledOnce()
      }finally{
        await db.query(`INSERT INTO "PlatformBusinessPermission" VALUES ('co','writer','project','shared','project.edit')`)
      }
      // Revoke a real grant after the scoped frame read, not merely before
      // opening a new stream. A terminal result requires fresh authorization;
      // progress may use the bounded interval, but not an expired check.
      for(const terminal of [true,false]){
        const attempt=job()
        await store.submit(shared,attempt)
        expect((await store.claim('live-edit'))?.dispatch.id).toBe(attempt.id)
        await store.append(attempt.id,{kind:'summary',delta:'first'})
        const receiving=caller.events(attempt.id)
        const readFrames=store.frames.bind(store)
        try{
          expect((await receiving.next()).value).toEqual({cursor:1,frame:{kind:'summary',delta:'first'}})
          const delayed=vi.spyOn(store,'frames').mockImplementationOnce(async(...args)=>{
            const batch=await readFrames(...args)
            await db.query(`DELETE FROM "PlatformBusinessPermission" WHERE "businessId"='co' AND "userId"='writer' AND permission='project.edit'`)
            if(!terminal)await new Promise(resolve=>setTimeout(resolve,1100))
            return batch
          })
          try{
            await store.append(attempt.id,terminal?{kind:'result',output}:{kind:'summary',delta:'withheld'})
            // Destroyed HTTP streams may reject or end; neither may deliver
            // the already-read frame. The durable journal remains untouched.
            const next=await receiving.next().catch(()=>({done:true as const}))
            expect(next.done).toBe(true)
            expect(delayed).toHaveBeenCalledOnce()
            expect((await store.status(attempt.id,shared)).cursor).toBe(2)
            await expect(caller.status(attempt.id)).rejects.toThrow('403')
          }finally{delayed.mockRestore()}
        }finally{
          await receiving.return(undefined).catch(()=>{})
          await db.query(`INSERT INTO "PlatformBusinessPermission" SELECT 'co','writer','project','shared','project.edit'
            WHERE NOT EXISTS (SELECT 1 FROM "PlatformBusinessPermission" WHERE "businessId"='co' AND "userId"='writer' AND kind='project' AND "resourceId"='shared' AND permission='project.edit')`)
          if(!terminal){
            await store.status(attempt.id,shared,true)
            await store.append(attempt.id,{kind:'failed',code:'fixture cleanup'})
          }
        }
      }
      await store.submit(shared,task)
      expect((await caller.status(task.id)).state).toBe('pending')
      const invoked=vi.fn()
      const inFlight=step(store,'live-edit',async()=>({...metadata,async generateJsonText(r){
        invoked()
        await once(r.signal!,'abort')
        throw Error('revoked')
      }}),s=>authorizeProject(db,s))
      await vi.waitFor(()=>expect(invoked).toHaveBeenCalledOnce())
      await db.query(`UPDATE "PlatformBusinessMember" SET "revokedAt"=now() WHERE "userId"='writer'`)
      await inFlight
      expect((await store.status(task.id,shared)).finished).toBeTruthy()
      await expect(caller.models()).rejects.toThrow('403')
      await expect(caller.status(task.id)).rejects.toThrow('403')
      await expect(caller.cancel(task.id)).rejects.toThrow('403')
      await expect(caller.events(task.id).next()).rejects.toThrow('403')
      await db.query(`UPDATE "CodeProject" SET "ownerId"='new' WHERE id='workspace-code'`)
      await expect(authorizeProject(db,{...shared,userId:'admin',capability:'chat.respond'})).rejects.toThrow()
    }finally{await store.status(task.id,shared,true);service.close()}
  })
  it('executes the bundled project loop and Mail prompt over authenticated turns, preserving domain exceptions',async()=>{
    const config={secret,origin}
    const authority={scope:{...scope,revision:2},check:async()=>{}}
    const data=projectFixture()
    const generation=vi.fn(async(_r:unknown,step:number)=>projectStep(step))
    const result=await runWorkflow(authority,'project',{...data,generate:generation},config)
    expect(result.kind).toBe('done')
    expect(generation).toHaveBeenCalledTimes(2)
    const fault=Error('denied by product')
    await expect(runWorkflow(authority,'project',{...data,generate:async()=>{throw fault}},config)).rejects.toBe(fault)
    const m={scope:{...scope,mailRequestId:'mail1',capability:'email.design' as const},check:async()=>{}}
    const mail=await runWorkflow(m,'mail',{title:'Shop',input:{projectId:'first',requestId:'mail1',prompt:'new',media:[]},
      generate:async(r:{schemaName:string})=>{expect(r.schemaName).toBe('ZoeMailDesignV1');return {text:'{"subject":"Hi"}'}}},config)
    expect(mail).toEqual({kind:'done',value:{subject:'Hi'}})
    await expect(runWorkflow(m,'project',{...data,generate:generation},config)).rejects.toThrow('UNAVAILABLE')
    expect(generation).toHaveBeenCalledTimes(2)
  })
  it('plans through the service and delegates the numbered, priced attempt',async()=>{
    const base={version:1,name:'Simulation',projectType:'fullstack-app',targets:['web'],
      requirements:{backend:false,database:false,auth:false,storage:false,payments:false,email:false,commerce:false},
      pages:['Play'],stackId:'tanstack-start-v1',deployment:{preference:'managed-runtime'}}
    const model='gpt-6-luna'
    const generate=vi.fn(async()=>({text:JSON.stringify(base),metadata:{...output.metadata,model}}))
    vi.stubEnv('OPENAI_API_KEY','fixture')
    try{
      const result=await runWorkflow({scope:{userId:'owner',workspaceId:'owner',capability:'website.generate'},check:async()=>{}},'plan',
        {prompt:'Create a simulation',metering:{pinnedCandidate:{provider:'openai',model,tier:'economy',reason:'test'}},generate},{secret,origin})
      expect(generate).toHaveBeenCalledWith(expect.objectContaining({model}),0,expect.objectContaining({system:expect.any(String)}))
      expect(result).toMatchObject({kind:'done',value:{routing:{selected:{model}}}})
    }finally{vi.unstubAllEnvs()}
  })
  it('selects a browser command remotely after admission and journals before returning',async()=>{
    const recordSelection=vi.fn(async()=>{})
    const command={op:'navigate',path:'/purchasing'}
    const result=await runWorkflow({scope,check:async()=>{}},'debug',{
      identity:{attemptId:randomUUID(),snapshotSha256:'a'.repeat(64),executionId:'synthetic-test'},
      checks:[command,{op:'assert-text',text:'Purchasing'}],userRequest:'Test purchasing',
      observation:{kind:'debug-observation',sequence:0,outcome:'ready',state:{route:'/',cookieCount:0,pendingRpc:0,rpcResponses:0,
        postSuccess:0,postFailure:0,lastRpcStatus:0},diagnostics:[],text:'Synthetic page',accessibility:'button Create',jpeg:null,viewport:{width:1280,height:720}},
      assertSyntheticAdmission:async()=>{},claim:async(a:{requestSha256:string})=>({...a,ordinal:77,sequence:0}),
      generate:async()=>({text:JSON.stringify({commandJson:JSON.stringify(command)})}),recordOutcome:async()=>{},recordSelection
    },{secret,origin})
    expect(result).toMatchObject({kind:'done',value:{command}})
    expect(recordSelection).toHaveBeenCalledOnce()
  })
  it('measures concurrent Build and Mail traffic with real durable dispatch',async()=>{
    const stop=new AbortController()
    const sqlBefore=await db.query('SELECT xact_commit,blks_hit,blks_read FROM pg_stat_database WHERE datname=current_database()')
    const samples:number[]=[],mail:number[]=[],build:number[]=[]
    let active=0,peak=0,clients=0,waiting=0,rss=0
    const slow:Resolve=async(...args)=>{
      const adapter=await resolve(...args)
      if(!('generateJsonText' in adapter))throw Error()
      return {...adapter,async generateJsonText(r){
        active++;peak=Math.max(peak,active)
        try{
          await new Promise(done=>setTimeout(done,r.schemaName==='build'?100:5))
          return await adapter.generateJsonText(r)
        }finally{active--}
      }}
    }
    const monitor=setInterval(()=>{
      clients=Math.max(clients,db.totalCount)
      waiting=Math.max(waiting,db.waitingCount)
      rss=Math.max(rss,process.memoryUsage.rss())
    },5)
    const wakeQueue=await store.listen('zoeai_queue')
    const workers=[work(store,'application-generation',slow,stop.signal),work(store,'interactive',slow,stop.signal)]
    try{
      await Promise.all(Array.from({length:16},async(_,i)=>{
        const isMail=i%2===1
        const d=job()
        const start=performance.now()
        const auth={...scope,capability:isMail?'email.design' as const:'application.generate' as const}
        const r={...request,schemaName:isMail?'mail':'build'}
        const output=await api(auth).run({...d,request:r},{...r,onReasoningSummaryDelta:()=>{samples.push(performance.now()-start)}})
        expect(output.text).toBe('{"ok":true}')
        ;(isMail?mail:build).push(performance.now()-start)
      }))
    }finally{clearInterval(monitor);stop.abort();await Promise.all(workers);await wakeQueue()}
    expect(samples).toHaveLength(16)
    expect(peak).toBeGreaterThan(1)
    const after=await db.query('SELECT xact_commit,blks_hit,blks_read FROM pg_stat_database WHERE datname=current_database()')
    const delta=Object.fromEntries(Object.keys(after.rows[0]).map(k=>[k,Number(after.rows[0][k])-Number(sqlBefore.rows[0][k])]))
    process.stdout.write(JSON.stringify({concurrency:{samples,mail,build,peak,clients,waiting,rss,delta}})+'\n')
  },30000)
  it('keeps foreground work responsive during sustained background saturation',async()=>{
    // The extended run is opt-in; the normal suite always exercises the same
    // invariant. No provider network, real credentials or product data.
    const rounds=Number(process.env.ZOEAI_LOAD_ROUNDS??8)
    if(!Number.isInteger(rounds)||rounds<1||rounds>100)throw Error('ZOEAI_TEST_LOAD_ROUNDS')
    const stop=new AbortController()
    const deadline=AbortSignal.timeout(90000)
    const build={...scope,capability:'application.generate' as const}
    const research={...scope,capability:'research.web.search' as const}
    const mail={...scope,capability:'email.design' as const}
    const foreground=[{name:'mail',scope:mail},{name:'liveEdit',scope}]
    const fixtures=[{d:job(),s:build},{d:job(),s:research}]
    const held=new Set(fixtures.map(({d})=>d.id))
    const dispatches=new Map<string,number>(),started=new Set<string>()
    const samples:Record<string,{first:number[],complete:number[]}>={mail:{first:[],complete:[]},liveEdit:{first:[],complete:[]}}
    let release!:()=>void
    const barrier=new Promise<void>(done=>{release=done})
    let released=false,active=0,peak=0
    const adapter:Resolve=async(s,d,count)=>{
      const base=await resolve(s,d,count)
      if(!('generateJsonText' in base))throw Error('FIXTURE_TEXT_REQUIRED')
      return {...base,async generateJsonText(r){
        dispatches.set(d.id,(dispatches.get(d.id)??0)+1)
        active++;peak=Math.max(peak,active)
        try{
          if(held.has(d.id)){started.add(d.id);await barrier}
          return await base.generateJsonText(r)
        }finally{active--}
      }}
    }
    const run=(s:Scope,d:TextDispatch,r:AiJsonRequest=d.request)=>api(s).run(d,r,deadline)
    vi.stubEnv('ZOEAI_OPENAI_PARALLEL','4')
    const workers:Promise<void>[]=[]
    let wakeQueue:(()=>Promise<void>)|undefined
    let backgrounds:Promise<PromiseSettledResult<unknown>[]>|undefined
    try{
      wakeQueue=await store.listen('zoeai_queue')
      for(const lane of ['application-generation','research','interactive','live-edit'] as const)
        workers.push(work(store,lane,adapter,stop.signal))
      backgrounds=Promise.allSettled(fixtures.map(({d,s})=>run(s,d)))
      await vi.waitFor(()=>expect(started.size).toBe(2),{timeout:5000})
      for(let i=0;i<rounds;i++){
        const wave=await Promise.allSettled(foreground.map(async({name,scope:s})=>{
          const d=job(),start=performance.now()
          let first:number|undefined
          const result=await run(s,d,{...d.request,onReasoningSummaryDelta:()=>{first??=performance.now()-start}})
          const complete=performance.now()-start
          expect(result.text).toBe(output.text)
          expect(first).toBeDefined()
          expect(released).toBe(false)
          expect(active).toBeGreaterThanOrEqual(2)
          expect(dispatches.get(d.id)).toBe(1)
          expect((await api(s).status(d.id)).state).toBe('completed')
          samples[name]!.first.push(first!)
          samples[name]!.complete.push(complete)
        }))
        for(const result of wave)if(result.status==='rejected')throw result.reason
      }
      expect(peak).toBeLessThanOrEqual(4)
      for(const {d,s} of fixtures)expect((await api(s).status(d.id)).state).toBe('running')
      released=true;release()
      expect((await backgrounds).map(r=>r.status)).toEqual(['fulfilled','fulfilled'])
      expect(dispatches.size).toBe(2+rounds*2)
      expect([...dispatches.values()].every(n=>n===1)).toBe(true)
      const stats=(values:number[])=>{
        const sorted=[...values].sort((a,b)=>a-b)
        const q=(p:number)=>sorted[Math.ceil(p*sorted.length)-1]
        return {n:sorted.length,p50:q(.5),p95:q(.95),p99:q(.99),max:sorted.at(-1)}
      }
      process.stdout.write(JSON.stringify({foregroundSaturation:{rounds,peak,dispatches:dispatches.size,
        backgroundHeld:2,latencyMs:Object.fromEntries(Object.entries(samples).map(([name,v])=>[name,{first:stats(v.first),complete:stats(v.complete)}]))}})+'\n')
    }finally{
      // Release the fixture even on assertion failure so workers can drain.
      released=true;release()
      await backgrounds
      stop.abort()
      await Promise.all(workers)
      await wakeQueue?.()
      vi.unstubAllEnvs()
    }
  },120000)
  it('allows only one use of an agent continuation and checks current authority again',async()=>{
    const s={...scope,capability:'chat.respond' as const}
    const path='/v1/workflows'
    const send=async(data:object,ctx=s)=>{
      const body=JSON.stringify(data)
      return fetch(origin+path,{method:'POST',headers:headers(secret,path,ctx,body),body})
    }
    const first=await send({flow:'classification',data:{},operations:['generate']})
    const {key}=await first.json()
    expect(key).toBeTruthy()
    const answer={key,value:{action:'answer'}}
    expect((await send(answer,{...s,projectId:'other'})).status).toBe(404)
    expect(await (await send(answer)).json()).toEqual({kind:'done',value:answer.value})
    expect((await send(answer)).status).toBe(404)
    expect((await send({flow:'classification',data:{},operations:['generate','publish']})).status).toBe(400)
  })
})
