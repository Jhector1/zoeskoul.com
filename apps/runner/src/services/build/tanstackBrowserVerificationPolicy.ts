import { ZOEBUILD_TIMING as timing } from "@zoeskoul/build-executor-contracts";
import { BROWSER_CHECK_MAX_STEPS } from "@zoeskoul/build-executor-contracts";
import { performance } from "node:perf_hooks";

// Renderer v7 independently enforces 70s + 3s per validated check after handshake.
// The outer window includes container setup/handshake and a terminal relay margin.
export const THUMBNAIL_WINDOW_MS = timing.renderer.thumbnailWindowMs;
export const VERIFICATION_SLOT_WAIT_MS = timing.renderer.slotWaitMs;
export function browserVerificationWindowMs(steps:number):number {
  if(!Number.isSafeInteger(steps)||steps<0||steps>BROWSER_CHECK_MAX_STEPS)throw new Error("Invalid browser workload.");
  return timing.renderer.verificationHostBaseMs + timing.renderer.verificationHostStepMs * steps;
}
export type RendererHostFailure = "BROWSER_RENDERER_BUSY" | "BROWSER_VERIFICATION_DEADLINE" | "BROWSER_RENDERER_UNAVAILABLE";
export class RendererHostError extends Error {
  constructor(readonly code:RendererHostFailure){super(code);this.name="RendererHostError";}
}

/** One slot, no eviction: an admitted thumbnail may finish, but new ones cannot
 * overtake a waiting candidate. No extra containers or queue beyond one waiter. */
export function createRendererAdmission(now=()=>performance.now(), sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms))) {
  let occupied=false,waiting=false;
  return async function acquire(mode:"thumbnail"|"verification",available:()=>boolean):Promise<()=>void> {
    if(!available())throw new RendererHostError("BROWSER_RENDERER_UNAVAILABLE");
    if(waiting || (occupied&&mode==="thumbnail"))throw new RendererHostError("BROWSER_RENDERER_BUSY");
    if(occupied){
      waiting=true;
      const deadline=now()+VERIFICATION_SLOT_WAIT_MS;
      try {
        while(occupied){
          if(!available())throw new RendererHostError("BROWSER_RENDERER_UNAVAILABLE");
          if(now()>=deadline)throw new RendererHostError("BROWSER_RENDERER_BUSY");
          await sleep(Math.min(timing.renderer.slotPollMs,Math.max(1,deadline-now())));
        }
        if(now()>=deadline)throw new RendererHostError("BROWSER_RENDERER_BUSY");
      }finally{waiting=false;}
    }
    if(!available())throw new RendererHostError("BROWSER_RENDERER_UNAVAILABLE");
    occupied=true;
    let released=false;
    return ()=>{if(!released){released=true;occupied=false;}};
  };
}

/** Debug window includes metered model latency; final verification retains its original bound. */
export const BROWSER_DEBUG_WINDOW_MS=timing.renderer.debugWindowMs;
