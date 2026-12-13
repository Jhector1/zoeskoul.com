import { randomUUID } from "node:crypto";

export type DevelopmentMigrationIdentity=Readonly<{ownerKey:string;projectId:string;sourceVersion:number;attemptId:string;snapshotSha256:string}>;
export type DevelopmentMigrationDrainScope=DevelopmentMigrationIdentity & Readonly<{drainId:string}>;
type Drain = Readonly<{ id: string; at: number; deletionOperationId?:string; migration?:DevelopmentMigrationIdentity; phase?:"draining"|"ready"|"executing" }>;
const validMigration=(s:DevelopmentMigrationIdentity)=>/^u:[a-f0-9]{64}$/.test(s.ownerKey)&&/^[A-Za-z0-9_-]{4,128}$/.test(s.projectId)&&Number.isSafeInteger(s.sourceVersion)&&s.sourceVersion>=0&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s.attemptId)&&/^[a-f0-9]{64}$/.test(s.snapshotSha256);

/** A start was denied before allocation by the owner/project barrier. */
export class PreviewProjectDrainingError extends Error {
  constructor(migration:boolean){super(migration?"Development database migration in progress.":"Project deletion in progress.");this.name="PreviewProjectDrainingError";}
}
/** One runner process owns its preview map; drain locks it against new starts. */
export class PreviewProjectDrainRegistry {
  private readonly pending = new Map<string, number>();
  private readonly draining = new Map<string, Drain>();
  static readonly ttlMs = 60 * 60_000;

  private key(ownerKey: string, projectId: string): string {
    if (!ownerKey.trim() || !projectId.trim()) throw new Error("Forbidden.");
    return JSON.stringify([ownerKey, projectId]);
  }

  private sweep(now = Date.now()): void {
    for (const [key, drain] of this.draining) {
      if (!drain.migration && now - drain.at >= PreviewProjectDrainRegistry.ttlMs) this.draining.delete(key);
    }
  }

  assertNotDraining(ownerKey: string, projectId: string): void {
    this.sweep();
    const drain=this.draining.get(this.key(ownerKey,projectId));
    if (drain) {
      throw new PreviewProjectDrainingError(!!drain.migration);
    }
  }

  beginStart(ownerKey: string, projectId: string): () => void {
    this.assertNotDraining(ownerKey, projectId);
    const key = this.key(ownerKey, projectId);
    this.pending.set(key, (this.pending.get(key) ?? 0) + 1);
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      const count = this.pending.get(key) ?? 0;
      if (count <= 1) this.pending.delete(key);
      else this.pending.set(key, count - 1);
    };
  }

  /** Temporary drains remain exclusive. Durable deletion can retry only with
   * the same server-generated operation identity; it may never borrow a
   * temporary snapshot or persistent migration barrier. */
  beginDrain(ownerKey: string, projectId: string, deletionOperationId?: string): string {
    this.sweep();
    const key = this.key(ownerKey, projectId);
    if (deletionOperationId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(deletionOperationId))
      throw new Error("Invalid deletion operation.");
    const current = this.draining.get(key);
    if (current) {
      if (!current.migration && deletionOperationId !== undefined && current.deletionOperationId === deletionOperationId) {
        this.draining.set(key, {...current, at: Date.now()});
        return current.id;
      }
      throw new Error("Project deletion already in progress.");
    }
    if ((this.pending.get(key) ?? 0) > 0) {
      throw new Error("Preview startup in progress; retry project deletion.");
    }
    const id = `drain_${randomUUID()}`;
    this.draining.set(key, { id, at: Date.now(), ...(deletionOperationId ? {deletionOperationId} : {}) });
    return id;
  }

  releaseDrain(ownerKey: string, projectId: string, id: string): boolean {
    const key = this.key(ownerKey, projectId);
    const drain = this.draining.get(key);
    if (!drain || drain.migration || drain.deletionOperationId || drain.id !== id) return false;
    this.draining.delete(key);
    return true;
  }

  /** Persistent schema work must never inherit the deletion barrier TTL. */
  beginMigrationDrain(input:DevelopmentMigrationIdentity):DevelopmentMigrationDrainScope {
    if(!validMigration(input))throw Error("APP_DATABASE_MIGRATION_DRAIN_DENIED");
    const identity=Object.freeze({ownerKey:input.ownerKey,projectId:input.projectId,sourceVersion:input.sourceVersion,attemptId:input.attemptId,snapshotSha256:input.snapshotSha256});
    const id=this.beginDrain(identity.ownerKey,identity.projectId);
    this.draining.set(this.key(identity.ownerKey,identity.projectId),{id,at:Date.now(),migration:identity,phase:"draining"});
    return Object.freeze({...identity,drainId:id});
  }
  private migrationDrain(scope:DevelopmentMigrationDrainScope){
    if(!validMigration(scope))return undefined;
    const drain=this.draining.get(this.key(scope.ownerKey,scope.projectId)),m=drain?.migration;
    return drain&&m&&drain.id===scope.drainId&&m.sourceVersion===scope.sourceVersion&&m.attemptId===scope.attemptId&&m.snapshotSha256===scope.snapshotSha256?drain:undefined;
  }
  markMigrationDrainReady(scope:DevelopmentMigrationDrainScope){
    const drain=this.migrationDrain(scope);
    if(drain?.phase!=="draining")throw Error("APP_DATABASE_MIGRATION_DRAIN_DENIED");
    this.draining.set(this.key(scope.ownerKey,scope.projectId),{...drain,phase:"ready"});
  }
  claimMigrationExecution(scope:DevelopmentMigrationDrainScope){
    const drain=this.migrationDrain(scope);
    if(drain?.phase!=="ready")throw Error("APP_DATABASE_MIGRATION_DRAIN_DENIED");
    this.draining.set(this.key(scope.ownerKey,scope.projectId),{...drain,phase:"executing"});
  }
  migrationExecutionHeld(scope:DevelopmentMigrationDrainScope){return this.migrationDrain(scope)?.phase==="executing";}
  /** Caller must own authenticated durable completion; no HTTP deletion release. */
  releaseCompletedMigrationDrain(scope:DevelopmentMigrationDrainScope){
    if(!this.migrationExecutionHeld(scope))return false;
    return this.draining.delete(this.key(scope.ownerKey,scope.projectId));
  }

  reset(): void {
    this.pending.clear();
    this.draining.clear();
  }
}
