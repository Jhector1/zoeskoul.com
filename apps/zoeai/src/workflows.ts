import {createZoeBrowserDebugAgent,type ZoeBrowserDebugActivity} from './browserAgent'
import {planProject} from '@zoeskoul/ai-core/planProject'
import {retryZoeReadOnlyIntent} from '@zoeskoul/ai-core/intentRecovery'
import {agentEditPrompt,pageEditPrompt,ZOE_CAPABILITY_CONVERSATION_POLICY} from '@zoeskoul/ai-core/projectPrompts'
import {ZOE_NATURAL_CONVERSATION_POLICY} from '@zoeskoul/ai-core/zoeConversationV2'
import {randomUUID} from 'node:crypto'
import {digest,type Scope} from '@zoeskoul/ai-client/protocol'
import {operations,type Answer,type Reply,type Operation,type Workflow,type Abandon} from '@zoeskoul/ai-client/workflow'
import {draftMail} from '@zoeskoul/ai-core/mail'
import {limit,Refused} from './store'

// Each POST owns one turn. A continuation is single-use, bound to the full
// authenticated scope and never contains a callback address or executable code.
// Loss of this process requires the original encrypted checkpoint and journal.
type Start={flow:Workflow,data:any,operations:Operation[],recover:boolean}
type Pending={owner:string,advance:(answer:Answer)=>Promise<Reply>,reject:()=>void}
const bundle=new URL('../dist/project.mjs',import.meta.url).href
export async function loadAgent(){
  return (await import(/* @vite-ignore */ bundle)).project as (input:unknown)=>Promise<Reply>
}
export function workflows(authorize:(s:Scope)=>Promise<void>){
  const pending=new Map<string,Pending>()
  const active={project:0,mail:0,classification:0,page:0,plan:0,debug:0}
  let draining=false
  let drained:Promise<void>|undefined
  let finishDrain:(()=>void)|undefined
  const completeDrain=()=>{
    if(draining&&Object.values(active).every(count=>count===0))finishDrain?.()
  }
  const drain=()=>{
    if(drained)return drained
    draining=true
    drained=new Promise<void>(done=>{finishDrain=done})
    completeDrain()
    return drained
  }
  const handle=async(scope:Scope,request:Start|Answer|Abandon):Promise<Reply>=>{
    if(!request||typeof request!=='object'||Array.isArray(request))throw new Refused(400)
    const owner=digest(scope)
    if('key' in request){
      if(typeof request.key!=='string')throw new Refused(400)
      const resume=pending.get(request.key)
      if(!resume||resume.owner!==owner)throw new Refused(404)
      if('abandon' in request){
        if(request.abandon!==true||Object.keys(request).length!==2)throw new Refused(400)
        // A signed, exact-scope cleanup is allowed even after authority expires.
        // It returns no customer data and never cancels or refunds paid children.
        resume.reject()
        return {kind:'abandoned'}
      }
      pending.delete(request.key)
      try{await authorize(scope)}catch(e){resume.reject();throw e}
      return resume.advance(request)
    }
    if(draining)throw new Refused(503)
    const {flow,data,operations:offered,recover}=request
    if(!data||typeof data!=='object'||Array.isArray(data)||!Array.isArray(offered)||!offered.includes('generate')||
       offered.some(op=>!operations.includes(op))||new Set(offered).size!==offered.length)throw new Refused(400)
    if(flow==='plan'){
      if(scope.capability!=='website.generate'||offered.length!==1||!data.metering)throw new Refused()
    }else if(flow==='mail'){
      if(offered.length!==1||!['email.design','email.propose'].includes(scope.capability)||
         (scope.capability==='email.propose')!==(data.input?.plan===true)||data.input?.projectId!==scope.projectId||
         data.input?.requestId!==scope.mailRequestId||data.input?.identity!==undefined)throw new Refused()
    }else if(flow==='classification'){
      if(offered.length!==1||scope.capability!=='chat.respond')throw new Refused()
    }else if(flow==='page'){
      if(offered.length!==1||!['application.generate','website.edit'].includes(scope.capability)||
        data.editRequest?.schemaName!=='ZoeTargetedSourceEditV2')throw new Refused()
    }else if(flow==='debug'){
      if(!['application.generate','website.edit'].includes(scope.capability)||
         ['claim','assertSyntheticAdmission','recordSelection','recordOutcome'].some(k=>!offered.includes(k as Operation)))throw new Refused()
    }else if(flow!=='project'||!['application.generate','website.edit'].includes(scope.capability)||
      !Number.isSafeInteger(scope.revision)||scope.revision!==data.project?.sourceVersion)throw new Refused()
    await authorize(scope)
    // Admission may have started before shutdown while authorization was pending.
    if(draining)throw new Refused(503)
    if(active[flow]>=limit(flow.toUpperCase()+'_FLOWS',flow==='mail'?12:8,64))throw new Refused(429)
    active[flow]++
    let stopped=false
    let deliver!:(reply:Reply)=>void
    const turn=()=>new Promise<Reply>(done=>{deliver=done})
    const initial=turn()
    const call=async(operation:Operation,...args:unknown[])=>{
      if(stopped||!offered.includes(operation))throw new Refused()
      await authorize(scope)
      if(stopped)throw new Refused()
      const key=randomUUID()
      const answer=await new Promise<Answer>((resolve,reject)=>{
        const stop=(status:number)=>{stopped=true;pending.delete(key);clearTimeout(timer);reject(new Refused(status))}
        const timer=setTimeout(()=>stop(408),310000).unref()
        pending.set(key,{owner,reject:()=>stop(403),
          advance:answer=>{
            if(stopped)throw new Refused(408)
            clearTimeout(timer);const next=turn();resolve(answer);return next
          }})
        deliver({kind:'call',operation,args,key})
      })
      if(answer.fault)throw Object.assign(new Error('DOMAIN_REFUSED'),answer.fault,{key})
      return answer.value
    }
    const run=async():Promise<Reply>=>{
      if(flow==='mail'){
        const transport={generateJsonText:(r:unknown)=>call('generate',r)} as Parameters<typeof draftMail>[2]
        return {kind:'done',value:await draftMail(data.input,data.title,transport)}
      }
      if(flow==='plan')return planProject(data,(...args)=>call('generate',...args))
      if(flow==='classification'){
        let exhausted=false
        try{
          const value=await retryZoeReadOnlyIntent({authorize:()=>authorize(scope),classify:()=>call('generate'),
            shouldRetry:e=>(e as {recovery?:string}).recovery==='RETRY',onExhausted:()=>{exhausted=true}})
          return {kind:'done',value}
        }catch(e){if(exhausted)return {kind:'exhausted'};throw e}
      }
      const rules={ZOE_CAPABILITY_CONVERSATION_POLICY,ZOE_NATURAL_CONVERSATION_POLICY}
      if(flow==='page')return {kind:'done',value:await call('generate',{...data.editRequest,system:pageEditPrompt({...data.page,...rules})})}
      data.system=data.sourceScope==='standalone-draft'?"Prepare only the requested application source in the private standalone draft. No execution, save, dependency approval, resource allocation or deployment is authorized. Use the existing TanStack Start runtime and standard PostgreSQL/Prisma application data boundary. Implement application-owned authentication only when requested or necessary. Do not use real credentials or the ZoeBuild platform database. Preserve existing behavior and migration history. Use the same agent inspection, staging and exact patch tools. Report the result as unverified source, not a working deployment.":
        data.editPolicy?.page?pageEditPrompt({...data.editPolicy.page,...rules}):agentEditPrompt({...data.editPolicy,...rules})
      delete data.editPolicy
      for(const op of offered){
        const parts=op.split('.'),name=parts.pop()!
        let port=data
        for(const k of parts)port=port[k]
        port[name]=(...args:unknown[])=>call(op,...args)
      }
      if(flow==='debug'){
        const events:ZoeBrowserDebugActivity[]=[]
        const agent=createZoeBrowserDebugAgent({...data,onActivity:(event:ZoeBrowserDebugActivity)=>events.push(event)},data.cursor)
        const command=data.observation?await agent.nextCommand(data.observation):await agent.confirmClosed()
        return {kind:'done',value:{command,cursor:agent.cursor(),events}}
      }
      if(recover)data.recoverModelStep=(e:{recovery?:string})=>e.recovery??null
      return (await loadAgent())(data)
    }
    void run().then(async result=>{if(!stopped){await authorize(scope);deliver(result)}})
      .catch(e=>{if(!stopped)deliver(e?.key?{kind:'domain',key:e.key}:{kind:'failed'})})
      .finally(()=>{active[flow]--;completeDrain()})
    return initial
  }
  return Object.assign(handle,{drain})
}
