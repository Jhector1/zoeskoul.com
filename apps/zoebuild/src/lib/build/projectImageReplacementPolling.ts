import { ZOEBUILD_TIMING as timing } from "@zoeskoul/build-executor-contracts";
const policy=timing.replacementRead;

/** Preserve HTTP status and Retry-After through the client boundary. A malformed
 * receipt is not a transport failure; auth and stale paths must not spin. */
export function replacementRetryAfter(raw:string|null,now=Date.now()):number|null {
  if(!raw)return null;
  const delay=/^\d{1,9}$/.test(raw)?Number(raw)*1000:Date.parse(raw)-now;
  return Number.isSafeInteger(delay)?Math.max(0,delay):null;
}
export function replacementReadBackoff(error:unknown,failures:number,random= Math.random):Readonly<{delayMs:number;automatic:boolean}> {
  const info=error as {status?:unknown;retryAfterMs?:unknown;name?:unknown}|null;
  const status=info?.status;
  const transient=status===undefined?(error instanceof TypeError||info?.name==="TimeoutError"||info?.name==="AbortError"):
    typeof status==="number"&&[408,429,500,502,503,504].includes(status);
  const base=Math.min(policy.retryMaxMs,policy.retryBaseMs*2**Math.min(20,Math.max(0,failures-1)));
  const jitter=Math.floor(base*0.2*Math.max(0,Math.min(1,random())));
  const server=typeof info?.retryAfterMs==="number"&&Number.isSafeInteger(info.retryAfterMs)&&info.retryAfterMs>=0?info.retryAfterMs:0;
  return {delayMs:Math.max(Math.min(policy.retryMaxMs,base+jitter),server),automatic:transient&&failures<policy.maxConsecutiveFailures&&server<=policy.maxRetryAfterMs};
}

/** One owner, one timer, one request. Focus/events cannot bypass an active
 * backoff. Hidden tabs stop observation; explicit retry/session recovery can
 * re-arm a bounded circuit, without reissuing any replacement command. */
export function createReplacementReadPoll(input:Readonly<{
  read:(signal:AbortSignal)=>Promise<number|null>;
  visible:()=>boolean;
  onFailure:()=>void;
  now?:()=>number;
  random?:()=>number;
  schedule?:(fn:()=>void,delay:number)=>ReturnType<typeof setTimeout>;
  cancel?:(timer:ReturnType<typeof setTimeout>)=>void;
}>) {
  const now=input.now??Date.now, schedule=input.schedule??setTimeout, cancel=input.cancel??clearTimeout;
  let disposed=false,done=false,blocked=false,failures=0,notBefore=0;
  let timer:ReturnType<typeof setTimeout>|undefined,request:AbortController|undefined;
  function clear(){if(timer!==undefined)cancel(timer);timer=undefined;}
  function arm(delay:number){
    clear();if(disposed||done||blocked||request||!input.visible())return;
    timer=schedule(()=>{timer=undefined;void poll();},Math.max(0,delay,notBefore-now()));
  }
  async function poll(){
    if(disposed||done||blocked||request||!input.visible())return;
    if(now()<notBefore){arm(notBefore-now());return;}
    const owned=new AbortController();request=owned;
    let next:number|null=null;
    try {
      const delay=await input.read(owned.signal);
      if(disposed||owned.signal.aborted)return;
      failures=0;notBefore=0;done=delay===null;next=delay;
    } catch(error) {
      if(disposed||owned.signal.aborted)return;
      const decision=replacementReadBackoff(error,++failures,input.random);
      notBefore=now()+decision.delayMs;blocked=!decision.automatic;
      input.onFailure();next=blocked?null:decision.delayMs;
    } finally {
      request=undefined;
      if(!disposed&&!done&&!blocked&&input.visible()){
        // A visibility change may have canceled the old request while the new
        // tab became active. Resume only after that request has settled.
        if(owned.signal.aborted)arm(0);
        else if(next!==null)arm(next);
      }
    }
  }
  return {
    start:(delay=0)=>arm(delay),
    wake:(rearm=false)=>{
      if(disposed||done||!input.visible())return;
      if(blocked){if(!rearm||now()<notBefore)return;blocked=false;failures=0;}
      if(!request)arm(0);
    },
    visibilityChanged:()=>{if(!input.visible()){clear();request?.abort();}else if(!request&&!blocked)arm(0);},
    dispose:()=>{disposed=true;clear();request?.abort();},
  };
}
