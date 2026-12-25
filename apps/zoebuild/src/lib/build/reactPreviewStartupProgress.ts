import { ZOEBUILD_TIMING as timing } from "@zoeskoul/build-executor-contracts";
/** Fixed presentation weights, not elapsed time or an estimate of remaining work. */
export function parseNativePreviewProgress(v:unknown):number|null {
  return typeof v==="number"&&[0,10,20,35,50,60,70,75].includes(v)?v:null;
}
export function nativePreviewProgressLabel(percent:number):string {
  switch(percent){
    case 0:return "Verifying saved source";
    case 10:return "Waiting for preview admission";
    case 20:return "Preparing workspace";
    case 35:return "Preparing dependencies";
    case 50:return "Starting application runtime";
    case 60:return "Checking application server";
    case 70:return "Verifying server response";
    case 75:return "Confirming preview lease";
    case 80:return "Preparing isolated preview access";
    case 90:return "Verifying preview document";
    case 100:return "Preview document verified";
    default:return "Preparing saved preview";
  }
}

/** Polls evidence only. Neither a missed poll nor elapsed time advances progress. */
export function observeNativePreviewProgress(input:{
  fetchClient:(path:string,init:RequestInit)=>Promise<Response>;
  path:string;requestId:string;sourceVersion:number;report:(percent:number)=>void;
}):()=>void {
  let stopped=false, last=0, failures=0, delayMs:number=timing.startup.progressPollMs;
  let timer:ReturnType<typeof setTimeout>|undefined;
  let inFlight:AbortController|undefined;
  const schedule=()=>{if(!stopped)timer=setTimeout(()=>{void poll();},delayMs);};
  function unavailable(){
    // A missing route (mixed release), auth failure or unavailable observer
    // should never generate an endless stream of failing requests. This
    // terminates telemetry only, not the authoritative startup request.
    failures++;
    delayMs=Math.min(timing.startup.progressPollMaxMs,timing.startup.progressPollMs*2**failures);
    if(failures>=timing.startup.progressMaxFailures)stopped=true;
  }
  async function poll(){
    if(stopped)return;
    const abort=new AbortController();
    inFlight=abort;
    const timeout=setTimeout(()=>abort.abort(),timing.startup.progressRequestMs);
    try{
      const res=await input.fetchClient(input.path,{method:"POST",credentials:"same-origin",cache:"no-store",
        headers:{"Content-Type":"application/json","Accept":"application/json"},
        body:JSON.stringify({requestId:input.requestId,sourceVersion:input.sourceVersion}),signal:abort.signal});
      if(res.status===202){
        // Pending registration is normal. Reduce polling while no proof exists.
        failures=0;delayMs=Math.min(timing.startup.progressPollMaxMs,Math.max(2*timing.startup.progressPollMs,delayMs*2));return;
      }
      if(!res.ok){unavailable();return;}
      failures=0;delayMs=timing.startup.progressPollMs;
      const body=await res.json();
      const value=body?.ok===true?parseNativePreviewProgress(body.percent):null;
      if(!stopped&&value!==null&&value>last){last=value;input.report(value);}
    }catch{if(!stopped)unavailable();/* Observability failure cannot interrupt the preview. */}
    finally{clearTimeout(timeout);inFlight=undefined;schedule();}
  }
  schedule();
  return ()=>{stopped=true;clearTimeout(timer);inFlight?.abort();};
}
