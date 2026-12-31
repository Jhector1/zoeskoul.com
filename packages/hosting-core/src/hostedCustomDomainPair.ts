// The two-host limit is the legacy pair protocol, not the new capacity.
export const HOSTED_CUSTOM_DOMAIN_LIMIT=2;
export const HOSTED_MULTI_CUSTOM_DOMAIN_LIMIT=10;
export const HOSTED_DOMAIN_REDIRECT_LIMIT=HOSTED_MULTI_CUSTOM_DOMAIN_LIMIT+1;

/** Admission is enabled only after a coordinated upgrade of the gateway and
 * independent renewal owner. Existing explicit independent grants remain readable. */
export function hostedCustomDomainAdmissionLimit(env:Readonly<Record<string,string|undefined>>):number {
 return env.ZOEBUILD_CUSTOM_DOMAINS_ENABLED==="1"&&env.ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED==="1"&&env.ZOEBUILD_HOSTED_MULTI_DOMAINS_ENABLED==="1"?HOSTED_MULTI_CUSTOM_DOMAIN_LIMIT:HOSTED_CUSTOM_DOMAIN_LIMIT;
}
export function hostedCustomHostnameSetAllowed(hosts:readonly string[],independent:boolean):boolean {
 return new Set(hosts).size===hosts.length&&hosts.length<=(independent?HOSTED_MULTI_CUSTOM_DOMAIN_LIMIT:HOSTED_CUSTOM_DOMAIN_LIMIT)&&(independent||hosts.length!==2||isCustomDomainPair(hosts[0]!,hosts[1]!));
}


/** V1 supports an exact www/non-www pair, not unrelated aliases. No public suffix guessing. */
export function isCustomDomainPair(a:string,b:string):boolean{
 return a!==b&&(a===`www.${b}`&&!b.startsWith("www.")||b===`www.${a}`&&!a.startsWith("www."));
}
export function effectivePrimaryCustomHostname(ready:readonly string[],preferred:string|null):string|null{
 if(preferred!==null)return ready.includes(preferred)?preferred:null;
 return ready.find(h=>h.startsWith("www."))??ready[0]??null;
}
export function customDomainRedirectTarget(ready:readonly string[],preferred:string|null,enabled:boolean):string|null{
 return enabled&&ready.length===2&&isCustomDomainPair(ready[0]!,ready[1]!)?effectivePrimaryCustomHostname(ready,preferred):null;
}
