import "server-only";
import type {PrismaClient} from "@zoeskoul/db";
import {projectHostedProductionRuntimeGrant,readHostedRuntimeGrantScopes} from "./hostedProductionRuntimeGrant";
import {projectHostedProductionRouteGrants} from "./hostedProductionRouteGrant";
import {invokeHostedRouteGrant,invokeHostedRuntimeGrant} from "../runtime/privatePublishControl";
import {hostedRouteCoverage,hostedDatabaseCoverage} from "./hostedRenewalCoverage";
import type {HostedProductionRuntimeGrant} from "./hostedProductionRuntimeGrant";
import type {HostedProductionRouteGrant} from "./hostedProductionRouteGrant";

type Cycle=Readonly<{selected:number|null;projected:number;acknowledged:number;minimumExpiryMs:number|null;routeCoverageSha256?:string;databaseCoverageSha256?:string|null}>;
type Health={lastSuccess:number;lastFailure:number;lastCycle:Cycle|null};
/** Independent renewal loops share the worker lifetime, not each other's
 * failure or delay. No replay or extension of an old lease on error. */
export function startHostedRuntimeGrantSupervisor(client:PrismaClient){
 let stopped=false;
 // Counts distinguish a completed empty/partial cycle from acknowledged work.
 // Neither these counts nor lastSuccess prove coverage of an independent host
 // inventory. A controller must compare that inventory before handoff.
 const initial=():Health=>({lastSuccess:0,lastFailure:0,lastCycle:null});
 const health={database:initial(),routes:initial()};
 function loop(refresh:()=>Promise<Cycle>,warning:string,kind:keyof typeof health){
  let timer:ReturnType<typeof setTimeout>|undefined,inFlight:Promise<void>|undefined;
  // Start-to-start cadence: a slow SSH acknowledgement must not add another
  // full interval of idle time to a short lease. No overlapping cycles, no
  // extension of the grant, and a floor prevents a tight retry loop.
  const intervalMs=2000, minimumDelayMs=250;
  const tick=()=>{
   if(stopped)return;
   const started=Date.now();
   inFlight=refresh().then(cycle=>{if(!stopped){health[kind].lastCycle=Object.freeze(cycle);health[kind].lastSuccess=Date.now();}}).catch(()=>{health[kind].lastFailure=Date.now();console.warn(warning);}).finally(()=>{
    inFlight=undefined;
    if(!stopped)timer=setTimeout(tick,Math.max(minimumDelayMs,intervalMs-Math.max(0,Date.now()-started)));
   });
  };
  tick();return async()=>{if(timer)clearTimeout(timer);await inFlight;};
 }
 const database=loop(async()=>{
  const scopes=await readHostedRuntimeGrantScopes(client);
  let projected=0,acknowledged=0,minimumExpiryMs:number|null=null;
  const acknowledgedDatabases:HostedProductionRuntimeGrant[]=[];
  const results=await Promise.allSettled(scopes.map(async scope=>{
   const grant=await projectHostedProductionRuntimeGrant(client,scope);
   if(!grant)return;
   projected++;
   if(!stopped){await invokeHostedRuntimeGrant(grant);acknowledgedDatabases.push(grant);acknowledged++;minimumExpiryMs=minimumExpiryMs===null?grant.expiresAtMs:Math.min(minimumExpiryMs,grant.expiresAtMs);}
  }));
  if(results.some(r=>r.status==="rejected"))throw Error("HOSTED_RUNTIME_GRANT_RENEWAL_UNAVAILABLE");
  return {selected:scopes.length,projected,acknowledged,minimumExpiryMs,databaseCoverageSha256:hostedDatabaseCoverage(acknowledgedDatabases)};
 },"HOSTED_RUNTIME_GRANT_RENEWAL_UNAVAILABLE","database");
 const routes=loop(async()=>{
  let selected:number|null=null,acknowledged=0,minimumExpiryMs:number|null=null;
  const grants=await projectHostedProductionRouteGrants(client,process.env,count=>{selected=count;});
  const acknowledgedRoutes:HostedProductionRouteGrant[]=[];
  const results=await Promise.allSettled(grants.map(async grant=>{if(!stopped){await invokeHostedRouteGrant(grant);acknowledgedRoutes.push(grant);acknowledged++;minimumExpiryMs=minimumExpiryMs===null?grant.expiresAtMs:Math.min(minimumExpiryMs,grant.expiresAtMs);}}));
  if(results.some(r=>r.status==="rejected"))throw Error("HOSTED_ROUTE_GRANT_RENEWAL_UNAVAILABLE");
  return {selected,projected:grants.length,acknowledged,minimumExpiryMs,routeCoverageSha256:hostedRouteCoverage(acknowledgedRoutes)};
 },"HOSTED_ROUTE_GRANT_RENEWAL_UNAVAILABLE","routes");
 return {observation(){return {stopped,database:{...health.database},routes:{...health.routes}};},async stop(){stopped=true;await Promise.all([database(),routes()]);}};
}
