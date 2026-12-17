export const SHOPIFY_PREVIEW_CAPABILITIES=["catalog","inventory","cart","orders","checkout","payments"] as const;
export type CommerceRouteObservation=Readonly<{provider:string;environment:string;capability:string;connected:boolean}>;
export function shopifyPreviewRouted(routes:readonly CommerceRouteObservation[]):boolean{
 return SHOPIFY_PREVIEW_CAPABILITIES.every(capability=>{
  const matching=routes.filter(route=>route.environment==="test"&&route.capability===capability);
  return matching.length===1&&matching[0]!.provider==="shopify"&&matching[0]!.connected===true;
 });
}
