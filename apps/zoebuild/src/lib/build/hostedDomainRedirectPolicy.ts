/** Stored and leased redirect policy. The canonical address uses its private
 * reservation key, never a client-supplied platform host. A destination is a
 * hostname, not an arbitrary URL or proxy/fetch instruction. */
import {customDomainRedirectTarget,effectivePrimaryCustomHostname,HOSTED_DOMAIN_REDIRECT_LIMIT} from "./hostedCustomDomainPair";
export type DomainRedirect = [source:string,target:string,kind:"project"|"external"];
const LABEL="[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST=new RegExp("^"+LABEL+"(?:\\."+LABEL+")+$");
const RESERVATION=new RegExp("^"+LABEL+"\\.sites\\.zoebuild\\.test$");
const RESERVED=["zoebuild.site","zoeskoul.com","sites.zoebuild.test"];
const RESERVED_TLDS=new Set(["example","invalid","localhost","local","internal","test"]);
function need(value:unknown):asserts value {if(!value)throw Error("CUSTOM_DOMAIN_REDIRECT_INVALID");}
function publicHostname(value:string){
 return value.length<=253&&!/[^a-z0-9.-]/.test(value)&&HOST.test(value)&&!value.split(".").some(label=>label.startsWith("xn--"))&&/^[a-z][a-z0-9-]*$/.test(value.split(".").at(-1)!)&&!RESERVED_TLDS.has(value.split(".").at(-1)!);
}
function externalHostname(value:string,platformDomain:string){
 return publicHostname(value)&&![...RESERVED,platformDomain].some(s=>value===s||value.endsWith("."+s));
}
export function platformPublicHostname(reservation:string,platformDomain:string){
 need(RESERVATION.test(reservation)&&publicHostname(platformDomain));
 return reservation.slice(0,-".sites.zoebuild.test".length)+"."+platformDomain;
}
function parse(raw:unknown,canonical:string,domain:string):DomainRedirect[]{
 need(RESERVATION.test(canonical)&&publicHostname(domain)&&Array.isArray(raw)&&raw.length<=HOSTED_DOMAIN_REDIRECT_LIMIT);
 const rows:DomainRedirect[]=raw.map(row=>{
  need(Array.isArray(row)&&row.length===3&&typeof row[0]==="string"&&typeof row[1]==="string"&&(row[2]==="project"||row[2]==="external"));
  const [source,target,kind]=row as DomainRedirect;
  need((source===canonical||externalHostname(source,domain))&&source!==target);
  need(kind==="project"?(target===canonical||externalHostname(target,domain)):externalHostname(target,domain));
  return [source,target,kind];
 });
 need(new Set(rows.map(r=>r[0])).size===rows.length);
 const sources=new Set(rows.map(r=>r[0]));
 // A single-hop policy is intentional: no same-project chains or cycles.
 need(rows.every(r=>!sources.has(r[1])));
 return rows.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
}
export function projectDomainRedirects(raw:unknown,canonical:string,custom:readonly string[],domain:string):DomainRedirect[]{
 const rows=parse(raw,canonical,domain);
 const names=new Set([canonical,...custom]);
 return rows.filter(([source,target,kind])=>names.has(source)&&(kind==="project"?names.has(target):!names.has(target)));
}
export function validateDomainRedirects(raw:unknown,canonical:string,custom:readonly string[],domain:string):DomainRedirect[]{
 const rows=parse(raw,canonical,domain);
 need(projectDomainRedirects(rows,canonical,custom,domain).length===rows.length);
 return rows;
}
export function setDomainRedirect(raw:unknown,canonical:string,custom:readonly string[],domain:string,sourceHost:string,destination:string|null):DomainRedirect[]{
 const platform=platformPublicHostname(canonical,domain);
 const source=sourceHost===platform?canonical:sourceHost;
 const names=new Set([canonical,...custom]);
 need(names.has(source));
 const rows=projectDomainRedirects(raw??[],canonical,custom,domain).filter(r=>r[0]!==source);
 if(destination!==null){
  const host=destination.trim().toLowerCase().replace(/^https:\/\//,"").replace(/\/$/,"");
  const target=host===platform?canonical:host;
  need(names.has(target)||externalHostname(target,domain));
  rows.push([source,target,names.has(target)?"project":"external"]);
 }
 return validateDomainRedirects(rows,canonical,custom,domain);
}
export function publicDomainRedirects(rows:readonly DomainRedirect[],canonical:string,domain:string){
 const platform=platformPublicHostname(canonical,domain);
 return rows.map(([source,target,kind])=>({source:source===canonical?platform:source,destination:"https://"+(target===canonical?platform:target)+"/",kind}));
}

/** Build the effective leased rules afresh on every renewal. Never persist
 * inferred redirects. Only an admitted, serving custom origin can be primary. */
export function effectiveDomainRedirects(raw:unknown,canonical:string,ready:readonly string[],domain:string,preferred:string|null,legacyPair:boolean){
 const pair=customDomainRedirectTarget(ready,preferred,legacyPair);
 const rules:DomainRedirect[]=raw==null
   ? pair?ready.filter(host=>host!==pair).map(host=>[host,pair,"project"]):[]
   : projectDomainRedirects(raw,canonical,ready,domain);
 const explicit=rules.find(([source,,kind])=>source===canonical&&kind==="project");
 const custom=rules.filter(([source,target])=>source!==canonical&&target!==canonical&&source!==preferred);
 const serving=ready.filter(host=>!custom.some(([source])=>source===host));
 const primary=effectivePrimaryCustomHostname(serving,preferred??explicit?.[1]??null);
 if(primary)custom.push([canonical,primary,"project"]);
 return validateDomainRedirects(custom,canonical,ready,domain);
}
