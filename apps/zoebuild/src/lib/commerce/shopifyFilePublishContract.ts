export type ShopifyFilePublishRequest = Readonly<{method:"files.publish";shop:string;confirmed:true;input:{assetId:string}}>;
export const SHOPIFY_PUBLISH_SHOP=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/;
export function parseShopifyFilePublish(value:unknown):ShopifyFilePublishRequest|null {
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 if(Object.keys(v).sort().join(",")!=="confirmed,input,method,shop"||v.method!=="files.publish"||v.confirmed!==true||typeof v.shop!=="string"||!SHOPIFY_PUBLISH_SHOP.test(v.shop)||!v.input||typeof v.input!=="object"||Array.isArray(v.input))return null;
 const i=v.input as Record<string,unknown>;
 if(Object.keys(i).join(",")!=="assetId"||typeof i.assetId!=="string"||!/^[A-Za-z0-9_-]{10,128}$/.test(i.assetId))return null;
 return {method:"files.publish",shop:v.shop,confirmed:true,input:{assetId:i.assetId}};
}
