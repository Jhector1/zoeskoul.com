import type { WorkerProgressScope } from "@zoeskoul/build-executor-contracts";
import type { PreviewOperationTimingSnapshot } from "./previewObservability.js";

type Entry = {
  scope: WorkerProgressScope; actorKey: string;
  snapshot: () => PreviewOperationTimingSnapshot;
  sourceVerified: boolean; capacityReserved: boolean;
  percent: number; expiresAt: number | null;
};
/** Presentation only: observes the existing synchronous startup. Never starts,
 * cancels, reserves, authorizes or retains a lease. Active requests are bounded;
 * when observation is unavailable, startup continues normally. */
export function createNativePreviewStartupProgress(now = Date.now, limit = 128) {
  const records = new Map<string, Entry>();
  const key = (actor: string, scope: WorkerProgressScope) =>
    JSON.stringify([actor,scope.buildProjectId,scope.sourceVersion,scope.requestId]);
  function prune() {
    for (const [id,entry] of records)
      if (entry.expiresAt !== null && entry.expiresAt <= now()) records.delete(id);
  }
  function percent(entry: Entry) {
    if (entry.expiresAt !== null) return entry.percent;
    const stages = entry.snapshot().stages;
    const ok = (stage: keyof typeof stages) => stages[stage].outcome === "ok";
    const dependencyReady = ok("dependency_install") ||
      (stages.dependency_install.outcome === "skipped" && stages.dependency_install.reason === "cache_hit");
    // Higher milestones require the corresponding observed proof. A health
    // probe alone is not a successful reattachment; the private start result is.
    const value = ok("first_ssr") ? 75 : ok("vite_readiness") ? 70 :
      ok("container_launch") ? 60 : dependencyReady && ok("workspace_create") ? 50 :
      ok("workspace_create") ? 35 : entry.capacityReserved ? 20 :
      entry.sourceVerified ? 10 : 0;
    entry.percent = Math.max(entry.percent,value);
    return entry.percent;
  }
  return {
    begin(actorKey: string, scope: WorkerProgressScope, snapshot: Entry["snapshot"]) {
      prune();
      const id=key(actorKey,scope);
      if(records.has(id)||records.size>=limit) return null;
      const entry: Entry={scope,actorKey,snapshot,sourceVerified:false,capacityReserved:false,percent:0,expiresAt:null};
      records.set(id,entry);
      return {
        sourceVerified:()=>{entry.sourceVerified=true;},
        capacityReserved:()=>{entry.capacityReserved=true;},
        finish:()=>{percent(entry);entry.expiresAt=now()+90_000;},
      };
    },
    read(actorKey:string,scope:WorkerProgressScope):number|null {
      prune();
      const entry=records.get(key(actorKey,scope));
      return entry ? percent(entry) : null;
    },
  };
}
export const nativePreviewStartupProgress=createNativePreviewStartupProgress();
