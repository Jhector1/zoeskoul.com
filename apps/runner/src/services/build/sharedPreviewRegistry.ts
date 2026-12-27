import { previewObservability } from "./previewObservability.js";
import { isWorkingPreviewCursor, type TanstackPreviewLeaseMode } from "@zoeskoul/build-executor-contracts";
import type { TanstackPreviewIdentity } from "./tanstackPreviewIdentity.js";

/** Canonical live TanStack full-stack preview leases. All preview admission,
 * cancellation, cleanup and project deletion share this single registry.
 * This is one in-process Runner owner; multi-replica support requires external leases.
 */
export type FullStackPreviewLease = Readonly<{
  id: string;
  /** Legacy callers remain immutable. No development lease is created by existing routes. */
  mode?: TanstackPreviewLeaseMode;
  ownerKey: string;
  buildProjectId: string;
  sourceVersion: number;
  identity: TanstackPreviewIdentity;
  containerId: string;
  basePath: string;
  createdAt: number;
  lastActivityAt: number;
  measureStorage?:()=>Promise<number>;
  reportStorage?:(measurement:PreviewStorageSnapshot,admit:boolean)=>Promise<void>;
  close(): Promise<void>;
}>;

export type PreviewLifecycleState = "idle" | "starting" | "ready" |
  "updating" | "recovering" | "closing" | "controlled_fallback";

/** Only emitted after validating an existing development lease's owner/project.
 * Still fail closed: this signals a retryable fence, not permission to read. */
export class DevelopmentPreviewRevisionTransitionError extends Error {
  constructor(readonly reason: "stale" | "updating" = "stale") { super("Preview not found."); this.name="DevelopmentPreviewRevisionTransitionError"; }
}

/** Explicit user stop is different from idle expiry or infrastructure recovery. */
export class PreviewUserPausedError extends Error {
  constructor() { super("Preview paused by user."); this.name="PreviewUserPausedError"; }
}
export type PreviewStorageSnapshot={bytes:number;pendingBytes:number;observedAt:number};
export class SharedFullStackPreviewRegistry {
  private storageClock=0;
  private readonly pendingStorage=new Map<string,number>();
  private readonly storageTails=new Map<string,Promise<void>>();

  // Inventory and admission share ordering, including while authority RPCs
  // are in flight. A rejected tentative hold must never leak into a refresh.
  private async orderedStorage<T>(owner:string,work:()=>Promise<T>):Promise<T>{
    const prior=this.storageTails.get(owner)??Promise.resolve();
    const task=prior.then(work);
    const tail=task.then(()=>{},()=>{});
    this.storageTails.set(owner,tail);
    try{return await task;}finally{if(this.storageTails.get(owner)===tail)this.storageTails.delete(owner);}
  }

  storageInventory(owner:string){
    return this.orderedStorage(owner,()=>this.measureStorage(owner));
  }

  private async measureStorage(owner:string){
    // Timestamp the start, never the completion of potentially overlapping scans.
    const observedAt=this.storageClock=Math.max(Date.now(),this.storageClock+1);
    const pendingBytes=this.pendingStorage.get(owner)??0;
    const leases=this.list().filter(l=>l.ownerKey===owner);
    const sessions=await Promise.all(leases.map(async lease=>{
      let storageBytes:number|null=null;
      try{storageBytes=await lease.measureStorage?.()??null;}catch{/* retain the previous charge */}
      return {buildProjectId:lease.buildProjectId,previewId:lease.id,
        state:lease.basePath.startsWith("/quarantined/")?"recovering" as const:this.stateForProject(owner,lease.buildProjectId),
        storageBytes};
    }));
    const storage=sessions.some(s=>s.storageBytes===null)?null:
      {observedAt,pendingBytes,bytes:sessions.reduce((n,s)=>n+s.storageBytes!,0)};
    return {storage,sessions};
  }

  private async reportMeasured(owner:string,report:NonNullable<FullStackPreviewLease["reportStorage"]>,admit:boolean){
    const {storage}=await this.measureStorage(owner);
    if(!storage)throw Error("PREVIEW_STORAGE_MEASUREMENT_UNAVAILABLE");
    await report(storage,admit);
  }

  syncStorage(owner:string,report:NonNullable<FullStackPreviewLease["reportStorage"]>,admit:boolean){
    return this.orderedStorage(owner,()=>this.reportMeasured(owner,report,admit));
  }

  async holdStorage(owner:string,bytes:number,report:NonNullable<FullStackPreviewLease["reportStorage"]>){
    let current=0,closed=false;
    const set=(amount:number)=>{
      const total=(this.pendingStorage.get(owner)??0)-current+amount;
      if(!Number.isSafeInteger(total)||total<0)throw Error("PREVIEW_STORAGE_INVALID_HOLD");
      if(total)this.pendingStorage.set(owner,total);else this.pendingStorage.delete(owner);
      current=amount;
    };
    const resize=(amount:number)=>this.orderedStorage(owner,async()=>{
      if(closed||!Number.isSafeInteger(amount)||amount<0)throw Error("PREVIEW_STORAGE_INVALID_HOLD");
      const prior=current;
      set(amount);
      try{await this.reportMeasured(owner,report,true);}
      catch(error){set(prior);throw error;}
    });
    await resize(bytes);
    // Retire synchronously only at handoff to a measured lease or teardown.
    return {resize,release(){if(!closed){set(0);closed=true;}}};
  }
  private readonly live = new Map<string, FullStackPreviewLease>();
  private readonly closing = new Map<string, Promise<void>>();
  // Activity touches must not invalidate a successful probe. Registration,
  // revision commits and quarantine each create a distinct lifecycle generation.
  private readonly generations = new Map<string, symbol>();
  private readonly healthChecks = new Map<string, Readonly<{
    generation: symbol; result: Promise<boolean>;
  }>>();
  /** Exclusive per-lease updates; always account for pending updates on close. */
  private readonly updates = new Map<string, Promise<void>>();
  private readonly activeUpdates = new Set<string>();
  private readonly startingProjects = new Set<string>();
  // Process-local like the canonical leases. Bound lifetime and size; no
  // persisted credentials or production runtime state is involved.
  private readonly userPaused = new Map<string,{previewId:string;expiresAt:number}>();
  private pruneUserPauses(now=Date.now()) {
    for(const [key,pause] of this.userPaused)
      if(pause.expiresAt<=now && !this.live.has(pause.previewId))this.userPaused.delete(key);
  }
  assertProjectNotUserPaused(ownerKey:string,buildProjectId:string) {
    const key=this.projectKey(ownerKey,buildProjectId);
    if(this.userPaused.has(key)){this.pruneUserPauses();if(this.userPaused.has(key))throw new PreviewUserPausedError();}
  }
  async stopForOwner(ownerKey:string,buildProjectId:string,previewId:string) {
    const lease=this.live.get(previewId),key=this.projectKey(ownerKey,buildProjectId);
    if(!lease){
      // An identical completed request is idempotent, not permission to
      // pause an arbitrary project or to stop a replacement lease.
      if(this.userPaused.get(key)?.previewId===previewId)return;
      throw Error("Preview not found.");
    }
    if(lease.ownerKey!==ownerKey||lease.buildProjectId!==buildProjectId)throw Error("Preview not found.");
    if(this.startingProjects.has(key))throw Error("Preview transition active.");
    this.pruneUserPauses();
    if(!this.userPaused.has(key)&&this.userPaused.size>=10_000)throw Error("Preview pause capacity unavailable.");
    this.userPaused.set(key,{previewId,expiresAt:Date.now()+12*60*60_000});
    // Close intent and pause are published before any await. Failed cleanup
    // keeps both the lease and its pause; no replacement may overcommit.
    await this.close(previewId);
  }
  resumeForOwner(ownerKey:string,buildProjectId:string) {
    const key=this.projectKey(ownerKey,buildProjectId),pause=this.userPaused.get(key);
    if(pause&&this.live.has(pause.previewId))throw Error("Preview teardown unconfirmed.");
    this.userPaused.delete(key);
  }

  private projectKey(ownerKey: string, buildProjectId: string) {
    if (!ownerKey || !buildProjectId) throw new Error("Preview identity required.");
    return `${ownerKey}\0${buildProjectId}`;
  }
  beginProjectStart(ownerKey: string, buildProjectId: string): () => void {
    const key = this.projectKey(ownerKey,buildProjectId);
    this.assertProjectNotUserPaused(ownerKey,buildProjectId);
    if (this.startingProjects.has(key)) throw new Error("Preview project transition already active.");
    this.startingProjects.add(key);
    let finished=false;
    return () => {
      if (finished) return;
      finished=true;
      this.startingProjects.delete(key);
    };
  }
  stateForProject(ownerKey: string, buildProjectId: string): PreviewLifecycleState {
    const key=this.projectKey(ownerKey,buildProjectId);
    if(this.startingProjects.has(key)) return "starting";
    const leases=this.list().filter(lease=>lease.ownerKey===ownerKey &&
      lease.buildProjectId===buildProjectId);
    if(leases.some(lease=>this.closing.has(lease.id))) return "closing";
    if(leases.some(lease=>lease.basePath.startsWith("/quarantined/"))) return "recovering";
    if(leases.some(lease=>this.updates.has(lease.id))) return "updating";
    if(leases.some(lease=>lease.mode==="development")) return "ready";
    if(leases.some(lease=>lease.mode==="immutable")) return "controlled_fallback";
    return "idle";
  }

  get(id: string) { return this.live.get(id) ?? null; }
  list() { return [...this.live.values()]; }
  count() { return this.live.size; }
  /** The operator can retire ephemeral previews only after all transitions
   * settle. Quarantined resources require the existing recovery authority. */
  maintenanceDrainReady(): boolean {
    return this.startingProjects.size===0 && this.updates.size===0 &&
      this.closing.size===0 && this.healthChecks.size===0 &&
      !this.list().some(lease=>lease.basePath.startsWith("/quarantined/"));
  }
  snapshot() {
    const quarantined = this.list().filter(item => item.basePath.startsWith("/quarantined/")).length;
    return {
      active: Math.max(0, this.live.size - quarantined),
      closing: this.closing.size,
      quarantined,
      totalReserved: this.live.size,
    } as const;
  }
  countForOwner(ownerKey: string) {
    return this.list().filter(item => item.ownerKey === ownerKey).length;
  }
  register(lease: FullStackPreviewLease) {
    if (!lease.id || !lease.ownerKey || !lease.buildProjectId ||
        !lease.identity?.fingerprint || this.live.has(lease.id))
      throw new Error("Invalid full-stack preview lease.");
    const mode = lease.mode ?? "immutable";
    if (mode !== "immutable" && mode !== "development")
      throw new Error("Invalid full-stack preview lease mode.");
    // Normalize legacy callers explicitly to immutable; all capacity and close
    // accounting remains shared across both modes.
    this.live.set(lease.id, { ...lease, mode });
    this.generations.set(lease.id, Symbol());
  }
  touch(id: string, at: number) {
    const lease = this.live.get(id);
    if (lease && Number.isFinite(at)) this.live.set(id, {...lease, lastActivityAt: at});
  }
  async close(id: string): Promise<boolean> {
    const lease = this.live.get(id);
    if (!lease) return false;
    const pending = this.closing.get(id);
    if (pending) { await pending; return true; }
    // Keep the reservation counted until Docker and the workspace both exit.
    // If removal fails, leave it counted so a replacement cannot overcommit.
    let settle!: () => void;
    let fail!: (error: unknown) => void;
    const marker = new Promise<void>((resolve, reject) => { settle = resolve; fail = reject; });
    // Publish the close intent synchronously. A health check already in flight
    // will reject reuse, and cleanup waits for that bounded check to finish.
    this.closing.set(id, marker);
    const endCleanup = previewObservability.beginCleanup();
    const task = (async () => {
      // Closing intent is published before waiting; an in-progress update may
      // finish its write but can never commit a new revision after close begins.
      const update = this.updates.get(id);
      if (update) await update;
      const healthCheck = this.healthChecks.get(id);
      if (healthCheck) await healthCheck.result.catch(() => false);
      await lease.close();
      this.live.delete(id);
      this.generations.delete(id);
      if(lease.reportStorage)await this.syncStorage(lease.ownerKey,lease.reportStorage,false)
        .catch(()=>console.warn("PREVIEW_STORAGE_RECONCILE_PENDING"));
    })();
    void task.then(() => endCleanup("ok"), () => endCleanup("error"));
    void task.then(settle, fail);
    try { await marker; return true; }
    finally { if (this.closing.get(id) === marker) this.closing.delete(id); }
  }

  /** The legacy immutable-preview transport must never serve a development
   * lease while writes are pending. The future development transport must use
   * an owner-authenticated route with its own update-aware read boundary. */
  developmentUpdatePending(id: string) { return this.updates.has(id); }
  /** Wait for the already-published update fence without authorizing reuse.
   * Callers must re-read authority and lease identity after this resolves. */
  async waitForDevelopmentSettled(id:string):Promise<FullStackPreviewLease|null> {
    const pending=this.updates.get(id);
    if(pending)await pending;
    const lease=this.live.get(id)??null;
    if(!lease || lease.mode!=="development" || this.closing.has(id) ||
        lease.basePath.startsWith("/quarantined/"))return null;
    return lease;
  }

  /** Phase 4E2: a read-only, owner-bound development request is permitted only
   * outside every update/close slot. This is NOT bearer-capability admission.
   * The caller rechecks this fence after the sandbox HTTP read returns so a
   * concurrent revision commit cannot release stale or partially written data.
   */
  assertDevelopmentReadOpen(input: Readonly<{
    previewId: string; ownerKey: string; buildProjectId: string;
    sourceVersion: number;
  }>): FullStackPreviewLease {
    const lease = this.live.get(input.previewId);
    if (!lease || lease.mode !== "development" ||
        !lease.ownerKey || lease.ownerKey !== input.ownerKey ||
        lease.buildProjectId !== input.buildProjectId ||
        !Number.isSafeInteger(input.sourceVersion) || input.sourceVersion < 1 ||
        lease.basePath.startsWith("/quarantined/") || this.closing.has(input.previewId))
      throw new Error("Preview not found.");
    if (lease.sourceVersion !== input.sourceVersion)
      throw new DevelopmentPreviewRevisionTransitionError("stale");
    if (this.updates.has(input.previewId))
      throw new DevelopmentPreviewRevisionTransitionError("updating");
    return lease;
  }

  /** Checks a development lease after each awaited admission/liveness step.
   * A close intent always wins over a pending or in-flight update. */
  assertDevelopmentUpdateOpen(id: string, expectedVersion: number,
    expectedFingerprint: string): FullStackPreviewLease {
    const lease = this.live.get(id);
    if (!lease || lease.mode !== "development" ||
        lease.basePath.startsWith("/quarantined/") ||
        this.closing.has(id) || !this.activeUpdates.has(id))
      throw new Error("Preview not found.");
    if (lease.sourceVersion !== expectedVersion ||
        lease.identity.fingerprint !== expectedFingerprint)
      throw new Error("Preview source is stale.");
    return lease;
  }

  /** Serialized per-lease transaction. New callers queue before their first
   * await; updates on unrelated projects may proceed independently. */
  async withDevelopmentUpdate<T>(id: string,
    operation: (lease: FullStackPreviewLease) => Promise<T>): Promise<T> {
    const predecessor = this.updates.get(id) ?? Promise.resolve();
    let release!: () => void;
    const slot = new Promise<void>(resolve => { release = resolve; });
    this.updates.set(id, slot);
    try {
      await predecessor;
      const lease = this.live.get(id);
      if (!lease || lease.mode !== "development" ||
          lease.basePath.startsWith("/quarantined/") || this.closing.has(id))
        throw new Error("Preview not found.");
      this.activeUpdates.add(id);
      return await operation(lease);
    } finally {
      this.activeUpdates.delete(id);
      release();
      if (this.updates.get(id) === slot) this.updates.delete(id);
    }
  }

  /** Commit only after the authorized workspace write has succeeded. */
  commitDevelopmentUpdate(id: string, input: Readonly<{
    expectedVersion: number;
    expectedFingerprint: string;
    nextVersion: number;
    nextIdentity: TanstackPreviewIdentity;
  }>): FullStackPreviewLease {
    const lease = this.assertDevelopmentUpdateOpen(id,
      input.expectedVersion, input.expectedFingerprint);
    if (!Number.isSafeInteger(input.nextVersion) ||
        input.nextVersion <= input.expectedVersion ||
        !input.nextIdentity?.fingerprint || !input.nextIdentity.sourceFingerprint ||
        input.nextIdentity.runtimeImageId !== lease.identity.runtimeImageId ||
        input.nextIdentity.dependencyFingerprint !== lease.identity.dependencyFingerprint ||
        input.nextIdentity.fingerprint === lease.identity.fingerprint)
      throw new Error("Invalid development preview identity.");
    const updated: FullStackPreviewLease = {...lease,
      sourceVersion: input.nextVersion, identity: input.nextIdentity,
      lastActivityAt: Date.now()};
    this.live.set(id, updated);
    this.generations.set(id, Symbol());
    return updated;
  }

  /** Domain handoff is deliberately separate from a monotonic HMR update.
   * Only the authorized startup coordinator may use it, under the exclusive
   * lease slot, after exact source/runtime equality and a fresh saved-head
   * attestation. No saved-to-working or arbitrary revision regression. */
  promoteIdenticalWorkingDevelopment(id:string,input:Readonly<{
    expectedVersion:number;expectedFingerprint:string;nextVersion:number;
    nextIdentity:TanstackPreviewIdentity;
  }>):FullStackPreviewLease {
    const lease=this.assertDevelopmentUpdateOpen(id,input.expectedVersion,input.expectedFingerprint);
    const next=input.nextIdentity;
    if(!isWorkingPreviewCursor(lease.sourceVersion)||!Number.isSafeInteger(input.nextVersion)||
        input.nextVersion<1||isWorkingPreviewCursor(input.nextVersion)||input.nextVersion>=lease.sourceVersion||
        next.fingerprint!==lease.identity.fingerprint||next.sourceFingerprint!==lease.identity.sourceFingerprint||
        next.dependencyFingerprint!==lease.identity.dependencyFingerprint||next.runtimeImageId!==lease.identity.runtimeImageId||
        next.toolchain!==lease.identity.toolchain||next.toolchainVersion!==lease.identity.toolchainVersion)
      throw Error("Invalid working preview promotion identity.");
    const promoted:FullStackPreviewLease={...lease,sourceVersion:input.nextVersion,identity:next,lastActivityAt:Date.now()};
    this.live.set(id,promoted);
    // A completed health probe or HMR stream for the working cursor is not
    // proof of the saved epoch. Invalidate health and require fresh read access.
    this.generations.set(id,Symbol());
    return promoted;
  }

  /** A failed or interrupted workspace write must never remain publicly
   * routable. Keep capacity reserved until Docker cleanup is confirmed. */
  quarantineDevelopmentUpdate(id: string): void {
    const lease = this.live.get(id);
    if (!lease || lease.mode !== "development" || !this.activeUpdates.has(id))
      throw new Error("Preview not found.");
    this.live.set(id, {...lease, basePath:`/quarantined/${id}/`});
    this.generations.set(id, Symbol());
  }

  /** Reattach only an exact, live, previously authorized mutable lease.
   * This never promotes an immutable preview or changes the source revision.
   * Caller MUST check current DB source authority before AND after this gate,
   * plus the private source/workspace records before releasing its identity.
   * No Docker allocation, capacity reservation, or source write happens here.
   */
  async claimDevelopmentReusable(input: Readonly<{
    ownerKey: string;
    buildProjectId: string;
    sourceVersion: number;
    identity: TanstackPreviewIdentity;
    maxLifetimeMs: number;
    healthCheck: (lease: FullStackPreviewLease) => Promise<boolean>;
  }>): Promise<FullStackPreviewLease | null> {
    const eligible = (candidate: FullStackPreviewLease): boolean =>
      candidate.mode === "development" &&
      candidate.ownerKey === input.ownerKey &&
      candidate.buildProjectId === input.buildProjectId &&
      candidate.sourceVersion === input.sourceVersion &&
      candidate.identity.fingerprint === input.identity.fingerprint &&
      candidate.identity.sourceFingerprint === input.identity.sourceFingerprint &&
      candidate.identity.dependencyFingerprint === input.identity.dependencyFingerprint &&
      candidate.identity.runtimeImageId === input.identity.runtimeImageId &&
      Number.isFinite(input.maxLifetimeMs) && input.maxLifetimeMs > 0 &&
      Date.now() >= candidate.createdAt &&
      Date.now() - candidate.createdAt < input.maxLifetimeMs &&
      !candidate.basePath.startsWith("/quarantined/") &&
      !this.closing.has(candidate.id) && !this.updates.has(candidate.id);
    const lease = this.list().find(eligible) ?? null;
    if (!lease) return null;
    const healthy = await this.checkLive(lease.id, input.healthCheck);
    if (!healthy) return null;
    const current = this.live.get(lease.id);
    if (!current || !eligible(current)) return null;
    previewObservability.recordLeaseReuse();
    return current;
  }

  /** Returns only an exact, live, freshly checked lease. Concurrent identical
   * claims share one bounded health check. A close intent always wins so a
   * stopped preview cannot be resurrected by a late health response.
   */
  async claimReusable(input: Readonly<{
    ownerKey: string;
    buildProjectId: string;
    sourceVersion: number;
    identity: TanstackPreviewIdentity;
    maxLifetimeMs: number;
    healthCheck: (lease: FullStackPreviewLease) => Promise<boolean>;
  }>): Promise<FullStackPreviewLease | null> {
    // Existing versioned-preview reuse MUST NOT claim a future mutable
    // development lease even if every source/dependency hash matches.
    const lease = this.list().find(candidate =>
      candidate.mode === "immutable" &&
      candidate.ownerKey === input.ownerKey &&
      candidate.buildProjectId === input.buildProjectId &&
      candidate.sourceVersion === input.sourceVersion &&
      candidate.identity.fingerprint === input.identity.fingerprint &&
      candidate.identity.sourceFingerprint === input.identity.sourceFingerprint &&
      candidate.identity.dependencyFingerprint === input.identity.dependencyFingerprint &&
      candidate.identity.runtimeImageId === input.identity.runtimeImageId &&
      Number.isFinite(input.maxLifetimeMs) && input.maxLifetimeMs > 0 &&
      Date.now()-candidate.createdAt < input.maxLifetimeMs &&
      !candidate.basePath.startsWith("/quarantined/")) ?? null;
    if (!lease) return null;
    const healthy = await this.checkLive(lease.id,input.healthCheck);
    if (!healthy) return null;
    previewObservability.recordLeaseReuse();
    return this.live.get(lease.id) ?? null;
  }

  /** Serializes bounded liveness checks with cleanup. This does not authorize
   * reuse by itself; callers must first verify owner/project/source identity. */
  async checkLive(id: string, healthCheck: (lease: FullStackPreviewLease) => Promise<boolean>) {
    const lease = this.live.get(id);
    const generation = this.generations.get(id);
    if (!lease || !generation || lease.basePath.startsWith("/quarantined/") || this.closing.has(id)) return false;
    let check = this.healthChecks.get(id);
    if (check && check.generation !== generation) {
      // Do not borrow a pending result for a previous committed revision.
      // Keep the single-flight invariant, then probe this exact generation.
      await check.result;
      if (this.closing.has(id) || this.generations.get(id) !== generation) return false;
      check = this.healthChecks.get(id);
      if (check && check.generation !== generation) return false;
    }
    if (!check) {
      const current = this.live.get(id);
      if (!current || this.generations.get(id) !== generation || this.closing.has(id)) return false;
      const pending = {generation, result:Promise.resolve().then(() => healthCheck(current)).then(Boolean, () => false)};
      check = pending;
      this.healthChecks.set(id, pending);
      void pending.result.finally(() => {
        if (this.healthChecks.get(id) === pending) this.healthChecks.delete(id);
      }).catch(() => undefined);
    }
    const healthy = await check.result;
    if (!healthy || this.closing.has(id) || this.generations.get(id) !== generation) return false;
    this.touch(id,Date.now());
    return true;
  }
  async drain(ownerKey: string, buildProjectId: string) {
    let removed = 0;
    for (const lease of this.list()) {
      if (lease.ownerKey === ownerKey && lease.buildProjectId === buildProjectId) {
        await this.close(lease.id);
        removed++;
      }
    }
    return removed;
  }
  async sweep(now: number, idleMs: number, hardMs: number, developmentHardMs=hardMs, developmentIdleMs=idleMs) {
    this.pruneUserPauses(now);
    const failures: unknown[] = [];
    for (const candidate of this.list()) {
      // Earlier teardown awaits may have allowed this lease to be touched or
      // advanced. Re-read the live entry immediately before publishing close.
      const lease=this.live.get(candidate.id);
      if(!lease)continue;
      const lifetime=lease.mode==="development"?developmentHardMs:hardMs;
      const hardExpired=now-lease.createdAt>=lifetime;
      const idleLimit=lease.mode==="development"?developmentIdleMs:idleMs;
      const idleExpired=now-lease.lastActivityAt>=idleLimit &&
        !this.updates.has(lease.id) && !this.healthChecks.has(lease.id) &&
        !this.startingProjects.has(this.projectKey(lease.ownerKey,lease.buildProjectId));
      // A quarantined startup has no browser to touch or drain it. Retry
      // verified teardown on the next sweep, retaining capacity until then.
      const failedStartup=lease.basePath.startsWith("/quarantined/");
      if(failedStartup||hardExpired||idleExpired) {
        // Fixed categories only; no owner, project, URL or capability data.
        console.info("RUNNER preview expiry",{mode:lease.mode??"immutable",reason:failedStartup?"failed_startup":hardExpired?"hard_lifetime":"idle",ageMs:now-lease.createdAt,idleMs:now-lease.lastActivityAt});
        // A failed teardown remains counted; do not starve later expired leases.
        try { await this.close(lease.id); } catch (error) { failures.push(error); }
      }
    }
    if (failures.length) throw failures[0];
  }
  /** Only safe when all preview operations are already settled (test teardown). */
  resetForTests() {
    if (this.closing.size || this.healthChecks.size || this.updates.size || this.startingProjects.size)
      throw new Error("Cannot reset active preview cleanup.");
    this.live.clear();
    this.generations.clear();
    this.userPaused.clear();
  }
}
export const sharedFullStackPreviews = new SharedFullStackPreviewRegistry();
