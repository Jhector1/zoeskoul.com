import {createHash} from "node:crypto";
import type {HostedProductionRouteGrant} from "./hostedProductionRouteGrant";
// Fixed positional protocol shared by the local deployment receipt and the
// actual acknowledged routes. No user identities, credentials or lease times.
// The V1 retained-host adapter currently refuses database-backed runtimes.
export function hostedRouteCoverage(grants:readonly HostedProductionRouteGrant[]):string {
 const rows=grants.map(g=>[g.projectId,g.operationId,g.deploymentId,g.fence,g.sourceVersion,g.artifactHash,g.objectSha256,g.activatedAt,g.hostname,g.databaseRequired] as const);
 if(rows.length>16||new Set(rows.map(r=>r[0])).size!==rows.length||rows.some(r=>r.some(v=>v===undefined||v===null)))throw Error("HOSTED_ROUTE_COVERAGE_INVALID");
 rows.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
 return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}
