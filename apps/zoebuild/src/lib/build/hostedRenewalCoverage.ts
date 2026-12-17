import {createHash} from "node:crypto";
import type {HostedProductionRouteGrant} from "./hostedProductionRouteGrant";
// Fixed positional protocol shared by the local deployment receipt and the
// actual acknowledged routes. No user identities, credentials or lease times.
// The V1 retained-host adapter currently refuses database-backed runtimes.
export function hostedRouteCoverage(grants:readonly HostedProductionRouteGrant[]):string {
 const rows=grants.map(g=>{
  const row=[g.projectId,g.operationId,g.deploymentId,g.fence,g.sourceVersion,g.artifactHash,g.objectSha256,g.activatedAt,g.hostname,g.databaseRequired] as const;
  // Preserve the exact historical canonical-only digest. A pair may not be
  // acknowledged by a canonical-only lease or by a lease with another redirect.
  const domains=[...g.customHostnames].sort();
  const redirect=g.redirectCustomHostname??null;
  if(domains.length>2||new Set(domains).size!==domains.length||redirect!==null&&(domains.length!==2||!domains.includes(redirect)))throw Error("HOSTED_ROUTE_COVERAGE_INVALID");
  return domains.length?[...row,domains,redirect] as const:row;
 });
 if(rows.length>16||new Set(rows.map(r=>r[0])).size!==rows.length||rows.some(r=>r.slice(0,10).some(v=>v===undefined||v===null)))throw Error("HOSTED_ROUTE_COVERAGE_INVALID");
 rows.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
 return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}
