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
