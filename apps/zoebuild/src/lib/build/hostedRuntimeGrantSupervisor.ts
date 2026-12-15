import "server-only";
import type {PrismaClient} from "@zoeskoul/db";
import {projectHostedProductionRuntimeGrant,readHostedRuntimeGrantScopes} from "./hostedProductionRuntimeGrant";
import {projectHostedProductionRouteGrants} from "./hostedProductionRouteGrant";
import {invokeHostedRouteGrant,invokeHostedRuntimeGrant} from "./privatePublishControl";

/** Independent renewal loops share the worker lifetime, not each other's
 * failure or delay. No replay or extension of an old lease on error. */
export function startHostedRuntimeGrantSupervisor(client:PrismaClient){
 let stopped=false;
 // This is observation, not a lease or proof that every retained application
 // is healthy. Only completed, acknowledged refreshes can advance readiness.
 const health={database:{lastSuccess:0,lastFailure:0},routes:{lastSuccess:0,lastFailure:0}};
 function loop(refresh:()=>Promise<void>,warning:string,kind:keyof typeof health){
  let timer:ReturnType<typeof setTimeout>|undefined,inFlight:Promise<void>|undefined;
  const tick=()=>{if(stopped)return;inFlight=refresh().then(()=>{health[kind].lastSuccess=Date.now();}).catch(()=>{health[kind].lastFailure=Date.now();console.warn(warning);}).finally(()=>{inFlight=undefined;if(!stopped)timer=setTimeout(tick,2000);});};
  tick();return async()=>{if(timer)clearTimeout(timer);await inFlight;};
 }
 const database=loop(async()=>{
  const scopes=await readHostedRuntimeGrantScopes(client);
  const results=await Promise.allSettled(scopes.map(async scope=>{
   const grant=await projectHostedProductionRuntimeGrant(client,scope);
   if(!stopped&&grant)await invokeHostedRuntimeGrant(grant);
  }));
  if(results.some(r=>r.status==="rejected"))throw Error("HOSTED_RUNTIME_GRANT_RENEWAL_UNAVAILABLE");
 },"HOSTED_RUNTIME_GRANT_RENEWAL_UNAVAILABLE","database");
 const routes=loop(async()=>{
  const grants=await projectHostedProductionRouteGrants(client);
  const results=await Promise.allSettled(grants.map(async grant=>{if(!stopped)await invokeHostedRouteGrant(grant);}));
  if(results.some(r=>r.status==="rejected"))throw Error("HOSTED_ROUTE_GRANT_RENEWAL_UNAVAILABLE");
 },"HOSTED_ROUTE_GRANT_RENEWAL_UNAVAILABLE","routes");
 return {observation(){return {stopped,database:{...health.database},routes:{...health.routes}};},async stop(){stopped=true;await Promise.all([database(),routes()]);}};
}
