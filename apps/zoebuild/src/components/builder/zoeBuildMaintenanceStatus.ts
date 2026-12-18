/** Presentation-only observer of the existing server-owned public projection.
 * It never authorizes or replays work, navigates, or reloads the workspace. */
export const maintenanceMessages = {
  preparing: "Preparing a platform update. You can keep working.",
  draining: "Securing active development sessions.",
  updating: "Updating platform services.",
  verifying: "Verifying platform services and reconnecting previews.",
  completed: "ZoeBuild has been updated.",
  restored: "The previous platform version has been restored.",
  cancelled: "The platform update was cancelled before maintenance.",
  attention: "The platform update is temporarily interrupted.",
  recovering: "Restoring platform services.",
} as const;
export type MaintenancePhase=keyof typeof maintenanceMessages;
export type MaintenanceStatus=Readonly<{schema:1;updateId:string;phase:MaintenancePhase;updatedAt:string;progress?:number}>;
export type MaintenanceObservation=Readonly<{status:MaintenanceStatus|null;uncertainUpdateId:string|null;uncertainPaused?:boolean}>;
export const emptyMaintenanceObservation:MaintenanceObservation={status:null,uncertainUpdateId:null};
export const maintenanceActive=(p:MaintenancePhase)=>["preparing","draining","updating","verifying","recovering","attention"].includes(p);
// Legacy shared Web omits progress; never substitute a fabricated percentage.
export function validMaintenanceProgress(phase:MaintenancePhase,value:unknown):value is number {
  if(typeof value!=="number"||!Number.isInteger(value))return false;
  if(phase==="completed")return value===100;
  return ["preparing","draining","updating","verifying"].includes(phase)&&value>=0&&value<100;
}
const milestoneMessages:Readonly<Record<number,string>>={
  0:"Preparing the update",5:"Securing development sessions",15:"Preparing platform infrastructure",
  25:"Securing hosted applications",35:"Checking saved work",40:"Verifying database backup",45:"Installing platform services",
  65:"Preparing application services",70:"Reconnecting infrastructure",80:"Starting and verifying services",95:"Finalizing the update",
};
export function maintenanceProgressMessage(status:MaintenanceStatus):string {
  return status.progress!==undefined?milestoneMessages[status.progress]??maintenanceMessages[status.phase]:maintenanceMessages[status.phase];
}
export function readMaintenanceStatus(value:unknown,now=Date.now()):MaintenanceStatus|null {
  if(!value||typeof value!=="object")return null;
  const v=value as Partial<MaintenanceStatus>;
  if(v.schema!==1||typeof v.updateId!=="string"||!(/^[0-9a-f]{16}$/.test(v.updateId))||typeof v.phase!=="string"||!Object.hasOwn(maintenanceMessages,v.phase)||typeof v.updatedAt!=="string")return null;
  const age=now-Date.parse(v.updatedAt);
  if(!Number.isFinite(age)||age< -120000||age>(maintenanceActive(v.phase)?30*60_000:2*60_000))return null;
  if(v.progress!==undefined&&!validMaintenanceProgress(v.phase,v.progress))return null;
  return {schema:1,updateId:v.updateId,phase:v.phase,updatedAt:v.updatedAt,...(v.progress===undefined?{}:{progress:v.progress})};
}
export function maintenancePresentation(observation:MaintenanceObservation,dismissed:string|null){
  const {status,uncertainUpdateId}=observation;
  const active=!!status&&maintenanceActive(status.phase);
  // The server remains the admission authority. Unknown/stale status must not
  // permanently disable the editor, nor can it be interpreted as completion.
  const pause=(active&&status.phase!=="preparing")||(!status&&!!uncertainUpdateId&&observation.uncertainPaused===true);
  const key=status?`${status.updateId}:${status.phase}`:uncertainUpdateId?`${uncertainUpdateId}:unknown`:null;
  return {active,pause,key,visible:key!==null&&(active||pause||dismissed!==key),dismissible:!active&&!pause};
}

type ObserverClock={now:()=>number;random:()=>number;schedule:(fn:()=>void,ms:number)=>ReturnType<typeof setTimeout>;cancel:(timer:ReturnType<typeof setTimeout>)=>void};
const defaultClock:ObserverClock={now:()=>Date.now(),random:()=>Math.random(),schedule:(fn,ms)=>setTimeout(fn,ms),cancel:timer=>clearTimeout(timer)};
/** One in-flight request per mounted app; stagger starts and back off on
 * unavailable status so reconnecting clients do not hammer shared Web. */
export function observeMaintenanceStatus(apiOrigin:string,publish:(value:MaintenanceObservation)=>void,request:typeof fetch=fetch,clock:ObserverClock=defaultClock):()=>void {
  const url=new URL("/api/zoebuild/maintenance",apiOrigin);
  let disposed=false,timer:ReturnType<typeof setTimeout>|undefined,controller:AbortController|undefined,deadline:ReturnType<typeof setTimeout>|undefined;
  let last:MaintenanceStatus|null=null,failures=0;
  const delay=(base:number,spread:number)=>base+Math.floor(clock.random()*spread);
  const poll=async()=>{
    timer=undefined;
    if(disposed)return;
    const current=new AbortController();controller=current;
    deadline=clock.schedule(()=>current.abort(),5000);
    let next:MaintenanceStatus|null=null;
    try {
      const response=await request(url,{method:"GET",cache:"no-store",credentials:"omit",signal:current.signal});
      if(response.ok)next=readMaintenanceStatus(await response.json(),clock.now());
      if(current.signal.aborted)next=null;
      // Do not display an older projection from the same deployment.
      if(next&&last&&next.updateId===last.updateId){
        if(Date.parse(next.updatedAt)<Date.parse(last.updatedAt))next=null;
        else if(next.progress!==undefined&&last.progress!==undefined&&next.progress<last.progress)next=null;
      }
    } catch { /* An unavailable projection is not a completion signal. */ }
    finally { if(deadline!==undefined)clock.cancel(deadline);deadline=undefined;controller=undefined; }
    if(disposed)return;
    if(next){last=next;failures=0;}else{failures=Math.min(failures+1,4);}
    const activeUpdateId=last&&maintenanceActive(last.phase)?last.updateId:null;
    const lastActive=activeUpdateId!==null;
    const uncertainPaused=!next&&last!==null&&maintenanceActive(last.phase)&&last.phase!=="preparing"&&clock.now()-Date.parse(last.updatedAt)<=30*60_000;
    publish({status:next,uncertainUpdateId:!next?activeUpdateId:null,...(uncertainPaused?{uncertainPaused:true}:{})});
    if(disposed)return;
    const nextDelay=next?(lastActive?delay(4000,2000):delay(15000,10000)):
      lastActive?delay(Math.min(25000,4000*2**(failures-1)),5000):delay(15000,10000);
    timer=clock.schedule(()=>void poll(),nextDelay);
  };
  timer=clock.schedule(()=>void poll(),delay(0,2000));
  return ()=>{disposed=true;controller?.abort();if(timer!==undefined)clock.cancel(timer);if(deadline!==undefined)clock.cancel(deadline);};
}
