/** Process-owned scheduler. The database ownership lock remains the distributed
 * exclusion authority; this loop only bounds local work and drains on shutdown. */
type ScanRow=Readonly<{id:string;projectId:string;meta:unknown}>;
export type GenerationWorkerLoop=Readonly<{stop:()=>Promise<void>;snapshot:()=>{closing:boolean;active:number;scanning:boolean;videoScanning:boolean}}>;
type Port<Row extends ScanRow>=Readonly<{scan:(cursor:string)=>Promise<readonly Row[]>;recover:(row:Row)=>Promise<unknown>;advanceVideos:()=>Promise<unknown>;advanceUploads?:()=>Promise<unknown>;advanceReplacements?:()=>Promise<unknown>;advanceEmails?:()=>Promise<unknown>;advanceStorage?:()=>Promise<unknown>;warn:(phase:"scan"|"recovery"|"video scan"|"upload scan"|"replacement scan"|"email scan"|"storage scan")=>void;now:()=>number;scanMs:number;maxConcurrent:number}>;
export function startGenerationWorkerLoop<Row extends ScanRow>(port:Port<Row>):GenerationWorkerLoop{
  if(!Number.isSafeInteger(port.maxConcurrent)||port.maxConcurrent<1||!Number.isSafeInteger(port.scanMs)||port.scanMs<1)throw Error("GENERATION_WORKER_LOOP_INVALID");
  let closing=false,cursor="",scanTask:Promise<void>|null=null,drain:Promise<void>|null=null;
  const maintenance=[
    ["video scan",port.advanceVideos],["upload scan",port.advanceUploads],
    ["replacement scan",port.advanceReplacements],["email scan",port.advanceEmails],
    ["storage scan",port.advanceStorage],
  ] as const;
  const pending=new Map<string,Promise<void>>();
  const active=new Map<string,Promise<void>>();
  const tick=()=>{
    if(closing)return;
    for(const [phase,advance] of maintenance){
      if(!advance||pending.has(phase))continue;
      const task=Promise.resolve().then(()=>{if(!closing)return advance();})
        .then(()=>{},()=>port.warn(phase)).finally(()=>{pending.delete(phase);});
      pending.set(phase,task);
    }
    if(scanTask||active.size>=port.maxConcurrent)return;
    scanTask=Promise.resolve().then(async()=>{
      if(closing)return;
      const rows=await port.scan(cursor);
      if(closing)return;
      if(!rows.length){cursor="";return;}
      for(const row of rows){
        if(closing||active.size>=port.maxConcurrent)break;
        cursor=row.id;
        if(active.has(row.projectId))continue;
        const meta=row.meta&&typeof row.meta==="object"?row.meta as Record<string,unknown>:null;
        if(typeof meta?.recoveryNextAt==="number"&&meta.recoveryNextAt>port.now())continue;
        const work=Promise.resolve().then(async()=>{if(!closing)await port.recover(row);}).catch(()=>{port.warn("recovery");}).finally(()=>{active.delete(row.projectId);});
        active.set(row.projectId,work);
      }
    }).catch(()=>{port.warn("scan");}).finally(()=>{scanTask=null;});
  };
  // Referenced timer intentionally owns the independent Node process lifetime.
  const timer=setInterval(tick,port.scanMs);
  tick();
  return {snapshot:()=>({closing,active:active.size,scanning:!!scanTask,videoScanning:pending.has("video scan")}),stop:()=>{
    if(drain)return drain;
    closing=true;clearInterval(timer);
    // No new claim after closing. Existing work settles through the unchanged
    // durable engine, not a synthetic browser AbortSignal or Stop request.
    drain=Promise.allSettled([...(scanTask?[scanTask]:[]),...pending.values(),...active.values()]).then(()=>{});
    return drain;
  }};
}
