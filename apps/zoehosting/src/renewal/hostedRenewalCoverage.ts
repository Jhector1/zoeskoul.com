import {hostedCustomHostnameSetAllowed,isCustomDomainPair} from "../../../zoebuild/src/lib/build/hostedCustomDomainPair.ts";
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
  if(!hostedCustomHostnameSetAllowed(domains,g.domainRedirects!==undefined)||redirect!==null&&(domains.length!==2||!isCustomDomainPair(domains[0]!,domains[1]!)||!domains.includes(redirect)))throw Error("HOSTED_ROUTE_COVERAGE_INVALID");
  const extended=(base:readonly unknown[])=>g.domainRedirects===undefined?base:[...base,["domain-redirects-v1",g.domainRedirects]];
  if(g.domainRedirects!==undefined&&redirect!==null)throw Error("HOSTED_ROUTE_COVERAGE_INVALID");
  if(g.socialImagePath!==undefined){
   if(typeof g.socialImagePath!=="string"||g.socialImagePath.length>512||g.socialImagePath.includes("..")||!/^\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:png|jpe?g|webp|gif)$(?![\s\S])/i.test(g.socialImagePath)||g.showZoeBuildBranding!==undefined&&typeof g.showZoeBuildBranding!=="boolean")throw Error("HOSTED_ROUTE_COVERAGE_INVALID");
   return extended([...row,domains,redirect,g.showZoeBuildBranding??null,["seo-image-v1",g.socialImagePath]]);
  }
  if(g.showZoeBuildBranding!==undefined){
   if(typeof g.showZoeBuildBranding!=="boolean")throw Error("HOSTED_ROUTE_COVERAGE_INVALID");
   return extended([...row,domains,redirect,g.showZoeBuildBranding]);
  }
  return extended(domains.length?[...row,domains,redirect]:row);
 });
 if(rows.length>16||new Set(rows.map(r=>r[0])).size!==rows.length||rows.some(r=>r.slice(0,10).some(v=>v===undefined||v===null)))throw Error("HOSTED_ROUTE_COVERAGE_INVALID");
 rows.sort((a,b)=>String(a[0])<String(b[0])?-1:String(a[0])>String(b[0])?1:0);
 return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

// Separate DB coverage protocol: no secrets or lease timestamps; pending
// grants are deliberately not eligible for retained maintenance coverage.
import type {HostedProductionRuntimeGrant} from "./hostedProductionRuntimeGrant";
export function hostedDatabaseCoverage(grants:readonly HostedProductionRuntimeGrant[]):string|null {
 if(grants.some(g=>g.phase!=="committed"))return null;
 const rows=grants.map(g=>[g.projectId,g.operationId,g.sourceOperationId,g.fence,g.deploymentId,g.sourceVersion,g.artifactHash,g.objectSha256,g.snapshotSha256,g.activationToken,g.resourceId,g.allocationId,g.database,g.clusterSystemId,g.ownerId,g.hostname]);
 if(rows.length>16||new Set(grants.map(g=>g.projectId)).size!==rows.length||rows.some(r=>r.some(v=>v===undefined||v===null)))throw Error("HOSTED_DATABASE_COVERAGE_INVALID");
 rows.sort((a,b)=>String(a[0])<String(b[0])?-1:String(a[0])>String(b[0])?1:0);
 return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}
