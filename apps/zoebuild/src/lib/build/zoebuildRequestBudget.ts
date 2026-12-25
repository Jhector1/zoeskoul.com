/** One monotonic admission budget. A timed-out caller can stop observing a
 * read/lease-touch operation, but this is NOT cancellation of a SQL statement.
 * Never use wait() for source mutations, challenge consumption or arbitrary
 * side effects. Those must settle and reconcile under their own contract. */
export class ZoeBuildRequestBudgetError extends Error {
  constructor(readonly status:408|504){super(status===408?"ZoeBuild request cancelled.":"ZoeBuild request deadline exceeded.");}
}
export function createZoeBuildRequestBudget(parent:AbortSignal,maximumMs:number){
  if(!Number.isSafeInteger(maximumMs)||maximumMs<1)throw new RangeError("Invalid preview request budget.");
  const deadline=performance.now()+maximumMs;
  const signal=AbortSignal.any([parent,AbortSignal.timeout(maximumMs)]);
  const assert=()=>{
    if(parent.aborted)throw new ZoeBuildRequestBudgetError(408);
    if(signal.aborted||performance.now()>=deadline)throw new ZoeBuildRequestBudgetError(504);
  };
  const failure=()=>new ZoeBuildRequestBudgetError(parent.aborted?408:504);
  const remaining=()=>{assert();return Math.max(0,Math.floor(deadline-performance.now()));};
  async function wait<T>(operation:()=>Promise<T>):Promise<T>{
    assert();
    let onAbort:()=>void=()=>{};
    try{
      const result=await new Promise<T>((resolve,reject)=>{
        onAbort=()=>reject(failure());
        signal.addEventListener("abort",onAbort,{once:true});
        // Always observe the underlying settlement, even after expiry.
        Promise.resolve().then(()=>{assert();return operation();}).then(resolve,reject);
      });
      assert();return result;
    }finally{signal.removeEventListener("abort",onAbort);}
  }
  return {signal,assert,remaining,wait,failure};
}
export type ZoeBuildRequestBudget=ReturnType<typeof createZoeBuildRequestBudget>;
