import {isWorkerProgressStage,parseWorkerProgressScope,sameWorkerProgressScope,parseBrowserProgressStep,WORKER_PROGRESS_MAX_EVENTS,type WorkerProgress,type WorkerProgressScope,type BrowserProgressStep} from "@zoeskoul/build-executor-contracts";

type Entry={scope:WorkerProgressScope;actorKey:string;history:WorkerProgress[];retain:boolean;expiresAt:number};
/** One existing build slot. Only source-free activity metadata is retained,
 * for one completed scoped request and a short final-poll window. */
export function createWorkerProgressRegistry(now=Date.now){
  let active:Entry|null=null,completed:Entry|null=null;
  const matches=(entry:Entry|null,scope:WorkerProgressScope,actorKey:string|undefined):entry is Entry=>!!entry&&actorKey===entry.actorKey&&sameWorkerProgressScope(scope,entry.scope);
  const completedEntry=()=>{if(completed&&completed.expiresAt<=now())completed=null;return completed;};
  return {
    async observe<T>(scope:WorkerProgressScope,actorKey:string,work:(report:(stage:string,browserStep?:BrowserProgressStep)=>void)=>Promise<T>,retain=false):Promise<T>{
      if(active||!parseWorkerProgressScope(scope)||!/^u:[a-f0-9]{64}$/.test(actorKey))return work(()=>{});
      // A redispatch cannot accidentally reuse an older observation history.
      if(matches(completedEntry(),scope,actorKey))completed=null;
      const entry:Entry={scope,actorKey,history:[],retain,expiresAt:0};active=entry;
      let lastBrowser:BrowserProgressStep|undefined;
      try{return await work((stage,browserStep)=>{
        if(active!==entry||!isWorkerProgressStage(stage))return;
        const last=entry.history.at(-1),sequence=(last?.sequence??0)+1;
        if(sequence>WORKER_PROGRESS_MAX_EVENTS)return;
        if(browserStep!==undefined){
          const checked=parseBrowserProgressStep(browserStep);
          if(!entry.retain||stage!=="browser"||!checked)return;
          if(checked.state==="running"){
            if(lastBrowser?(lastBrowser.state!=="completed"||checked.index!==lastBrowser.index+1):checked.index!==0)return;
          }else if(!lastBrowser||lastBrowser.state!=="running"||lastBrowser.index!==checked.index||lastBrowser.operation!==checked.operation)return;
          lastBrowser=checked;entry.history.push({sequence,stage,browserStep:checked});return;
        }
        if(last?.stage===stage&&!last.browserStep)return;
        entry.history.push({sequence,stage});
      });}finally{if(active===entry){active=null;if(entry.retain){entry.expiresAt=now()+90_000;completed=entry;}}}
    },
    read(scope:WorkerProgressScope,actorKey:string|undefined):WorkerProgress|null {
      const entry=matches(active,scope,actorKey)?active:matches(completedEntry(),scope,actorKey)?completed:null;
      return entry?.history.at(-1)??null;
    },
    readHistory(scope:WorkerProgressScope,actorKey:string|undefined):readonly WorkerProgress[]|null {
      const entry=matches(active,scope,actorKey)?active:matches(completedEntry(),scope,actorKey)?completed:null;
      return entry?.retain?entry.history.slice():null;
    },
  };
}
export const workerProgressRegistry=createWorkerProgressRegistry();

/** A conservative proof for abandoned verification, while the caller holds
 * the existing exclusive build slot. All stopped as well as running Runner
 * containers must be enumerated. A native development preview is not a
 * verification worker; every other purpose (including unknown labels) denies.
 * This helper never cancels, removes or inspects another user's resources. */
export function verificationWorkersQuiescent(containers:readonly {Labels?:Record<string,string>}[]):boolean {
 return containers.every(c=>c.Labels?.["com.zoeskoul.runner"]==="true"&&c.Labels["com.zoeskoul.runner.purpose"]==="tanstack-start-preview"&&
   /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(c.Labels["com.zoeskoul.runner.tanstack-run"]??""));
}
