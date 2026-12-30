/** Read-only task snapshot stream. Database change tokens are committed with
 * the canonical activity records, never a second event log. Reconnecting
 * receives a fresh authoritative snapshot and then reconciles saved history. */
/** In-memory acknowledgement only, never a generation outcome or a second journal.
 * Object identity distinguishes a fresh observation boundary even for an exact retry. */
export type ZoeTaskWatchHandoff=Readonly<{projectId:string;executionId:string;kind:"generation"|"verification"|"approval"}>;
export function pendingZoeTaskWatchHandoff(accepted:ZoeTaskWatchHandoff|null,observed:ZoeTaskWatchHandoff|null,projectId:string):ZoeTaskWatchHandoff|null {
  return accepted?.projectId===projectId&&accepted!==observed?accepted:null;
}
export const ZOE_TASK_WATCH_DURATION_MS=40_000;
export const ZOE_TASK_WATCH_CONNECTIONS_PER_HOUR=240;
const FRAME_LIMIT=256*1024;
export function zoeTaskWatchRetryAfter(value:string|null,now=Date.now()):number {
  if(value===null)return 0;
  const trimmed=value.trim();
  if(/^\d+$/.test(trimmed))return Math.min(3_600_000,Number(trimmed)*1000);
  const date=Date.parse(trimmed);
  return Number.isFinite(date)?Math.min(3_600_000,Math.max(0,date-now)):0;
}
export type ZoeTaskWatchSnapshot=Readonly<{key:string;active:boolean;payload:Record<string,unknown>}>;
function delay(ms:number,signal:AbortSignal){return new Promise<void>((resolve,reject)=>{
  if(signal.aborted){reject(signal.reason);return;}
  const done=()=>{signal.removeEventListener("abort",abort);resolve();};
  const timer=setTimeout(done,ms);
  const abort=()=>{clearTimeout(timer);signal.removeEventListener("abort",abort);reject(signal.reason);};
  signal.addEventListener("abort",abort,{once:true});
});}
export function createZoeTaskWatchResponse(input:Readonly<{
  signal:AbortSignal;read:(lastKey:string|null)=>Promise<ZoeTaskWatchSnapshot|null>;release:()=>void;
  durationMs?:number;intervalMs?:number;
}>):Response {
  const local=new AbortController(),encoder=new TextEncoder(),deadline=Date.now()+(input.durationMs??ZOE_TASK_WATCH_DURATION_MS);
  let previous:string|null=null,active=false,lastSend=0,closed=false;
  const dispose=()=>{if(closed)return;closed=true;local.abort();input.signal.removeEventListener("abort",dispose);input.release();};
  input.signal.addEventListener("abort",dispose,{once:true});if(input.signal.aborted)dispose();
  const stream=new ReadableStream<Uint8Array>({
    async pull(controller){
      try{
        while(!closed&&Date.now()<deadline){
          if(previous!==null)await delay(input.intervalMs??(active?1500:5000),local.signal);
          if(closed||Date.now()>=deadline)break;
          // Every read rechecks owner/source and exact execution. A missing
          // owner or invalidated session closes without advertising idle.
          const next=await input.read(previous);
          if(closed)break;
          if(!next)break;
          active=next.active;
          if(next.key!==previous||Date.now()-lastSend>=12_000){
            previous=next.key;lastSend=Date.now();
            const bytes=encoder.encode(`event: snapshot\ndata: ${JSON.stringify(next.payload)}\n\n`);
            if(bytes.byteLength>FRAME_LIMIT)throw Error("TASK_WATCH_FRAME_TOO_LARGE");
            controller.enqueue(bytes);return;
          }
        }
        controller.close();dispose();
      }catch(error){dispose();try{controller.error(error);}catch{}}
    },
    cancel(){dispose();},
  });
  return new Response(stream,{headers:{"Content-Type":"text/event-stream; charset=utf-8","Cache-Control":"private, no-store, no-transform","X-Accel-Buffering":"no","X-Content-Type-Options":"nosniff"}});
}
/** Per-process concurrency guard, in addition to the existing distributed
 * admission rate limiter. No long database transaction or connection is held. */
const open=new Map<string,number>();
export function acquireZoeTaskWatch(key:string):(()=>void)|null {
  const count=open.get(key)??0;if(count>=2)return null;open.set(key,count+1);
  let released=false;return ()=>{if(released)return;released=true;const remaining=(open.get(key)??1)-1;if(remaining<=0)open.delete(key);else open.set(key,remaining);};
}
export async function readZoeTaskWatch(response:Response,onSnapshot:(payload:unknown)=>Promise<void>,signal?:AbortSignal):Promise<void> {
  if(!response.ok||!response.headers.get("Content-Type")?.includes("text/event-stream"))throw Error("TASK_WATCH_UNAVAILABLE");
  const reader=response.body?.getReader();if(!reader)throw Error("TASK_WATCH_UNAVAILABLE");
  const cancel=()=>{void reader.cancel().catch(()=>{});};
  signal?.addEventListener("abort",cancel,{once:true});
  const decoder=new TextDecoder();let buffer="",frames=0;
  try{
    for(;;){signal?.throwIfAborted();const {done,value}=await reader.read();if(done)break;
      buffer+=decoder.decode(value,{stream:true});buffer=buffer.replace(/\r\n/g,"\n");
      let end:number;while((end=buffer.indexOf("\n\n"))>=0){
        const frame=buffer.slice(0,end);buffer=buffer.slice(end+2);
        if(frame.length>FRAME_LIMIT||++frames>128)throw Error("TASK_WATCH_INVALID");
        if(frame.startsWith("event: snapshot\ndata: "))await onSnapshot(JSON.parse(frame.slice("event: snapshot\ndata: ".length)));
        else throw Error("TASK_WATCH_INVALID");
      }
      if(buffer.length>FRAME_LIMIT)throw Error("TASK_WATCH_INVALID");
    }
    if(buffer.trim()||frames===0)throw Error("TASK_WATCH_INCOMPLETE");
  }finally{signal?.removeEventListener("abort",cancel);await reader.cancel().catch(()=>{});reader.releaseLock();}
}
/** Explicit same-attempt retry is eligible only with evidence that the exact
 * prior attempt stopped after one settled, replayable intent classification. */
export function canContinueZoeRecoveredIntent(value:unknown):boolean {
  if(!value||typeof value!=="object")return false;
  const v=value as Record<string,unknown>;
  if(v.ok!==true||v.state!=="terminal"||v.coverage==="partial"||!Array.isArray(v.operations)||v.operations.length!==1)return false;
  const row=v.operations[0];return Boolean(row&&row.purpose==="intent"&&row.status==="settled"&&row.result==="present"&&row.providerBound===true&&row.pricedReceiptRecorded===true&&row.reconciliationCase===false);
}
