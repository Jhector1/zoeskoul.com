import "server-only";
import type { CommerceProviderAdapterRegistration } from "./commerceRuntimeRegistry";
import {
  beginShopifyCommerceHostedCheckout,
  executeShopifyCommerceCartCommand,
  getShopifyCommerceProduct,
  listShopifyCommerceProducts,
  ShopifyCommerceRuntimeAdapterError,
} from "./shopifyCommerceRuntimeAdapter";

/** Shopify remains provider-hosted. Each operation still requires an owned,
 * active connection and server-side credential lookup. */
export const SHOPIFY_RUNTIME_REGISTRATION={
  manifest:{
    key:"shopify",
    displayName:"Shopify",
    connectionKinds:["oauth"],
    environments:["test","live"],
  },
  handlers:{
    "commerce.catalog":{capability:"commerce.catalog",requiresSecretStore:true,
      listProducts:listShopifyCommerceProducts,getProduct:getShopifyCommerceProduct},
    "commerce.inventory":{capability:"commerce.inventory"},
    "commerce.cart":{capability:"commerce.cart",requiresSecretStore:true,
      async executeCommand(client,input,context){
        if(!context.verifiedBuyerIp)throw new ShopifyCommerceRuntimeAdapterError();
        return executeShopifyCommerceCartCommand(client,input,context,{buyerIp:context.verifiedBuyerIp});
      }},
    "commerce.orders":{capability:"commerce.orders"},
    "commerce.checkout":{capability:"commerce.checkout",requiresSecretStore:true,
      beginCheckout:beginShopifyCommerceHostedCheckout},
    "commerce.payments":{capability:"commerce.payments",requiresSecretStore:false,executionMode:"provider-hosted"},
  },
} satisfies CommerceProviderAdapterRegistration;
