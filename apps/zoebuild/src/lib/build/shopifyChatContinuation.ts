/** Readiness is an observation only; it never authorizes runtime operations. */
export type ShopifySetupObservation = "unknown"|"no-store"|"not-connected"|"authorization-only"|"storefront-configured";
export function observeShopifyTestSetup(input: Readonly<{lookup:"loaded"|"failed";storePresent:boolean;connections:readonly Readonly<{provider:string;environment:string;status:string;storefrontConfigured?:boolean}>[]}>):ShopifySetupObservation {
  if(input.lookup!=="loaded")return "unknown";
  if(!input.storePresent)return "no-store";
  const test=input.connections.filter(c=>c.provider==="shopify"&&c.environment==="test");
  if(test.length>1)return "unknown";
  if(!test.length||test[0]!.status!=="active")return "not-connected";
  return test[0]!.storefrontConfigured===true?"storefront-configured":"authorization-only";
}
