import { projectLocalHealthSnapshot, type CheckStatus } from "./localHealthSnapshot";

type Check={label:string;status:CheckStatus;detail:string};
function record(value:unknown):Record<string,unknown>{
  return value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};
}
function observedAt(value:unknown,now:number):number|null {
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>0&&value<=now+5_000&&now-value<=60_000?value:null;
}
function count(value:unknown):number|null {
  return typeof value==="number"&&Number.isSafeInteger(value)&&value>=0?value:null;
}

/** Project only authenticated, bounded measurements. Missing checks remain
 * not-checked and policy/configuration values never become readiness claims. */
export function projectProductionZoeBuildHealth(raw:unknown,now=Date.now()) {
  const envelope=record(raw),application=record(envelope.application),runner=record(envelope.runner);
  const appTime=envelope.schema==="zoebuild.runtime-readiness.v1"?observedAt(envelope.observedAt,now):null;
  const runnerTime=envelope.schema==="zoebuild.runtime-readiness.v1"?observedAt(runner.observedAt,now):null;
  const deployment=record(runner.deployment);
  const base=projectLocalHealthSnapshot("zoebuild",null,now);
  const checks=base.checks.map(check=>{
    if(check.label==="Runner")return runnerTime===null
      ?{...check,status:"unavailable" as const,detail:"No fresh authenticated Runner readiness measurement."}
      :{...check,status:"partial" as const,detail:"Fresh authenticated Runner deployment snapshot received; image identity and synthetic execution were not measured."};
    if(check.label==="Native preview")return runnerTime===null||typeof deployment.admissionOpen!=="boolean"
      ?check:deployment.admissionOpen
        ?{...check,status:"partial" as const,detail:"Runner reports admission open; saved-source roundtrip, document response and HMR were not synthesized."}
        :{...check,status:"fail" as const,detail:"Runner measured native preview admission closed."};
    if(check.label==="Application database"&&appTime!==null)return application.databaseQuery===true
      ?{...check,status:"partial" as const,detail:"Capability-policy query succeeded against the platform database; isolated application database provisioning was not synthesized."}
      :{...check,status:"unavailable" as const,detail:"Platform database query did not complete."};
    if(check.label==="AI generation"&&appTime!==null&&application.capabilityPolicy===true)return {...check,status:"partial" as const,detail:"Active capability policy was read from the database; provider and credit-ledger execution were not invoked."};
    return check;
  });
  const build=record(deployment.build),previews=record(deployment.previews),runtimeChecks:Check[]=[];
  const activeBuilds=count(build.active),activePreviews=count(previews.active);
  if(runnerTime!==null&&(activeBuilds!==null||activePreviews!==null))runtimeChecks.push({label:"Runner workload snapshot",status:"partial",detail:`${activeBuilds??"unknown"} active builds; ${activePreviews??"unknown"} active previews. Point-in-time counters only.`});
  const times=[appTime,runnerTime].filter((value):value is number=>value!==null);
  return {...base,environment:"production" as const,collection:times.length===0?"unavailable" as const:"fresh" as const,
    observedAt:times.length?new Date(Math.min(...times)).toISOString():null,checks,runtimeChecks};
}
