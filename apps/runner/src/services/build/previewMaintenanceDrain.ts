import type {SharedFullStackPreviewRegistry} from "./sharedPreviewRegistry.js";

export type PreviewMaintenanceDrainResult = Readonly<{
  state: "drained" | "progress" | "busy" | "fence-unavailable";
  remaining: number;
}>;
/** Retire one already-admitted ephemeral preview via its canonical close.
 * No Docker enumeration, project data deletion, or replacement admission.
 * Serialize requests and recheck the trusted fence before each retirement. */
export function createPreviewMaintenanceDrainer(deps:Readonly<{
  registry:Pick<SharedFullStackPreviewRegistry,"maintenanceDrainReady"|"list"|"count"|"close">;
  fenceClosed:()=>boolean;
  otherWorkIdle:()=>boolean;
}>){
  let inFlight:Promise<PreviewMaintenanceDrainResult>|null=null;
  return function drain():Promise<PreviewMaintenanceDrainResult>{
    const result=(state:PreviewMaintenanceDrainResult["state"]):PreviewMaintenanceDrainResult=>({state,remaining:deps.registry.count()});
    if(!deps.fenceClosed())return Promise.resolve(result("fence-unavailable"));
    if(inFlight)return inFlight;
    if(!deps.otherWorkIdle()||!deps.registry.maintenanceDrainReady())return Promise.resolve(result("busy"));
    const lease=deps.registry.list()[0];
    if(!lease)return Promise.resolve(result("drained"));
    // No await before close publishes its reservation-preserving close intent.
    const task=(async()=>{
      if(!deps.fenceClosed())return result("fence-unavailable");
      await deps.registry.close(lease.id);
      return result(deps.registry.count()===0?"drained":"progress");
    })();
    inFlight=task;
    void task.finally(()=>{if(inFlight===task)inFlight=null;}).catch(()=>undefined);
    return task;
  };
}
