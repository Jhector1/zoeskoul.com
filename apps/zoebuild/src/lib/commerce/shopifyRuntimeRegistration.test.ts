import {describe,expect,it} from "vitest";
import {SHOPIFY_RUNTIME_REGISTRATION} from "./shopifyRuntimeRegistration";

describe("canonical Shopify runtime registration",()=>{
  it("supports authorized test and live OAuth connections without an activation token",()=>{
    expect(SHOPIFY_RUNTIME_REGISTRATION.manifest).toMatchObject({
      key:"shopify",displayName:"Shopify",connectionKinds:["oauth"],environments:["test","live"],
    });
    expect(Object.keys(SHOPIFY_RUNTIME_REGISTRATION.handlers).sort()).toEqual([
      "commerce.cart","commerce.catalog","commerce.checkout","commerce.inventory","commerce.orders","commerce.payments",
    ]);
    expect(SHOPIFY_RUNTIME_REGISTRATION.handlers["commerce.payments"]).toMatchObject({
      executionMode:"provider-hosted",requiresSecretStore:false,
    });
  });
});
