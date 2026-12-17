import {parseBrowserDebugCommand,parseBrowserDebugMessage,type BrowserDebugCommand,type BrowserDebugObservation,type BrowserFunctionalChecks,type WorkerProgressScope,sameWorkerProgressScope} from "@zoeskoul/build-executor-contracts";
const denied=()=>Error("APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
/** Same Runner build slot; a transient mailbox, never a browser or DB authority.
 * The durable control-plane journal owns paid selection. Lost outcomes are not replayed. */
export function createStandaloneBrowserDebugExchange(){
 type Pending={observation:BrowserDebugObservation;resolve:(command:BrowserDebugCommand)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>};
 type Entry={scope:WorkerProgressScope;actorKey:string;checks:BrowserFunctionalChecks;sequence:number;pending?:Pending;closed:boolean};
 let active:Entry|undefined;
 const owned=(scope:WorkerProgressScope,key:string|undefined)=>active&&key===active.actorKey&&sameWorkerProgressScope(scope,active.scope)?active:undefined;
 return {
  async run<T>(scope:WorkerProgressScope,actorKey:string,checks:BrowserFunctionalChecks,work:(next:(observation:BrowserDebugObservation)=>Promise<BrowserDebugCommand>)=>Promise<T>):Promise<T>{
   if(active||!/^u:[a-f0-9]{64}$/.test(actorKey))throw denied();
   const entry:Entry={scope:Object.freeze({...scope}),actorKey,checks,sequence:0,closed:false};active=entry;
   try{return await work(async raw=>{
    const observation=parseBrowserDebugMessage(raw);
    if(active!==entry||entry.closed||entry.pending||observation.kind!=="debug-observation"||observation.sequence!==entry.sequence)throw denied();
    return new Promise<BrowserDebugCommand>((resolve,reject)=>{
     const timer=setTimeout(()=>{if(entry.pending?.timer===timer){entry.pending=undefined;entry.closed=true;reject(denied());}},90_000);
     entry.pending={observation,resolve,reject,timer};
    });
   });}finally{entry.closed=true;if(entry.pending){clearTimeout(entry.pending.timer);entry.pending.reject(denied());entry.pending=undefined;}if(active===entry)active=undefined;}
  },
  read(scope:WorkerProgressScope,key:string|undefined){return owned(scope,key)?.pending?.observation??null;},
  submit(scope:WorkerProgressScope,key:string|undefined,sequence:unknown,value:unknown){
   const entry=owned(scope,key),pending=entry?.pending;
   if(!entry||!pending||entry.closed||sequence!==entry.sequence)return false;
   let command:BrowserDebugCommand;try{command=parseBrowserDebugCommand(value,entry.checks);}catch{return false;}
   if(command.op==="screenshot")return false;
   clearTimeout(pending.timer);entry.pending=undefined;entry.sequence++;if(command.op==="close")entry.closed=true;pending.resolve(command);return true;
  },
  cancel(scope:WorkerProgressScope,key:string|undefined){const entry=owned(scope,key);if(!entry)return false;entry.closed=true;if(entry.pending){clearTimeout(entry.pending.timer);entry.pending.reject(denied());entry.pending=undefined;}return true;},
 };
}
export const standaloneBrowserDebugExchange=createStandaloneBrowserDebugExchange();
