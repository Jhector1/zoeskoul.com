import {readFileSync} from "node:fs";

/** Local dev admission is owned by the canonical launcher. Production and tests
 * retain their existing authorization paths. No client input grants readiness. */
export function zoeDevAdmissionReady(env:NodeJS.ProcessEnv=process.env):boolean {
  if(env.NODE_ENV!=="development")return true;
  const file=env.ZOEBUILD_DEV_ADMISSION_FILE;
  const pid=Number(env.ZOEBUILD_DEV_ADMISSION_PID);
  if(!file||!Number.isSafeInteger(pid)||pid<=1)return false;
  try{process.kill(pid,0);return readFileSync(file,"utf8")==="ready\n";}catch{return false;}
}

/** Synthetic negative probes and explicit preview cancellation may pass before readiness.
 * Probes carry no real project identity; all paths still execute normal route auth. */
export function zoeDevBuildMutationBlocked(method:string,pathname:string,env:NodeJS.ProcessEnv=process.env):boolean {
  if(["GET","HEAD","OPTIONS"].includes(method)||!pathname.startsWith("/api/build/"))return false;
  if(method==="POST"&&/^\/api\/build\/projects\/zoebuild_readiness_probe\/preview\/(?:development\/start|preview_00000000-0000-4000-8000-000000000000\/development\/(?:read-access|update|hmr-ticket))$/.test(pathname))return false;
  if(method==="POST"&&/^\/api\/build\/projects\/[^/]+\/preview\/(?:[^/]+|operations\/[^/]+)\/cancel$/.test(pathname))return false;
  return !zoeDevAdmissionReady(env);
}
