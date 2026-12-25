import { ZOEBUILD_TIMING as timing, ZOEBUILD_PREVIEW_CAPACITY } from "@zoeskoul/build-executor-contracts";
/** A bounded, server-owned cold-start waiting order. Entries survive HTTP
 * requests (not Runner restart), allocate no containers, and carry no source,
 * credentials or browser capability. Only the authenticated saved-source
 * lifecycle may touch them. Abandoned/hidden browser requests expire without
 * requiring unload delivery; retries refresh presence without changing order.
 */
type Waiter = {ownerKey:string; projectId:string; touchedAt:number};
export class PreviewCapacityWaitQueue {
  private readonly waiters = new Map<string,Waiter>();
  constructor(private readonly limit:number=ZOEBUILD_PREVIEW_CAPACITY.maxQueueEntries, private readonly perOwner:number=ZOEBUILD_PREVIEW_CAPACITY.maxQueueEntriesPerOwner,
    private readonly ttlMs:number=timing.recovery.capacityQueueTtlMs, private readonly now=()=>performance.now()) {
    if (![limit,perOwner,ttlMs].every(n=>Number.isSafeInteger(n)&&n>0) || perOwner>limit)
      throw new Error("Invalid preview capacity queue policy.");
  }
  private key(ownerKey:string,projectId:string) { return JSON.stringify([ownerKey,projectId]); }
  private prune(now:number) {
    for(const [key,value] of this.waiters)
      if(now-value.touchedAt>=this.ttlMs)this.waiters.delete(key);
  }
  /** A new request cannot overtake an eligible older waiter. Owners at their
   * own session limit do not block other owners. Same-project retries coalesce.
   * Called synchronously with the existing reservation counters. */
  mayAdmit(ownerKey:string,projectId:string,available:boolean,eligible:(owner:string)=>boolean):boolean {
    if(!ownerKey||!projectId)throw new Error("Preview identity required.");
    const now=this.now();this.prune(now);
    const key=this.key(ownerKey,projectId),existing=this.waiters.get(key);
    if(existing)existing.touchedAt=now;
    else {
      if(this.waiters.size>=this.limit || [...this.waiters.values()].filter(x=>x.ownerKey===ownerKey).length>=this.perOwner)return false;
      this.waiters.set(key,{ownerKey,projectId,touchedAt:now});
    }
    if(!available||!eligible(ownerKey))return false;
    for(const [id,waiter] of this.waiters)
      if(eligible(waiter.ownerKey))return id===key;
    return false;
  }
  forget(ownerKey:string,projectId:string) { this.waiters.delete(this.key(ownerKey,projectId)); }
  resetForTests() { this.waiters.clear(); }
}
