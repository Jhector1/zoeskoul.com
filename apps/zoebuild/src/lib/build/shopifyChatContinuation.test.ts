import {describe,it,expect} from "vitest";
import {observeShopifyTestSetup} from "./shopifyChatContinuation";
const active={provider:"shopify",environment:"test",status:"active",storefrontConfigured:true};
const observation={lookup:"loaded" as const,storePresent:true,connections:[active]};
describe("Shopify authorization continuation",()=>{
 it("observes setup but not runtime success",()=>{expect(observeShopifyTestSetup(observation)).toBe("storefront-configured");expect(observeShopifyTestSetup({...observation,connections:[{...active,storefrontConfigured:false}]})).toBe("authorization-only");});
 it("rejects duplicate, failed and cross-environment observations",()=>{expect(observeShopifyTestSetup({...observation,connections:[active,active]})).toBe("unknown");expect(observeShopifyTestSetup({...observation,lookup:"failed"})).toBe("unknown");expect(observeShopifyTestSetup({...observation,connections:[{...active,environment:"live"}]})).toBe("not-connected");expect(observeShopifyTestSetup({...observation,storePresent:false})).toBe("no-store");});
});
