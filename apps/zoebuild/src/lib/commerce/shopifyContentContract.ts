export const SHOPIFY_PRODUCT_PAGE_METHODS=["products.page","products.search","collections.products"] as const;
export type ShopifyProductPageMethod=typeof SHOPIFY_PRODUCT_PAGE_METHODS[number];
export type ContentMethod=ShopifyProductPageMethod|"collections.list"|"metaobjects.list"|"metafields.get"|"pages.list"|"blogs.list";
export function isShopifyProductPageMethod(method:unknown):method is ShopifyProductPageMethod {return SHOPIFY_PRODUCT_PAGE_METHODS.includes(method as ShopifyProductPageMethod);}
export type DiscoveryMethod="files.list"|"definitions.list"|"entries.list"|"productMetafields.inspect";
export const CONTENT_METHODS=[...SHOPIFY_PRODUCT_PAGE_METHODS,"collections.list","metaobjects.list","metafields.get","pages.list","blogs.list"] as const;
export const DISCOVERY_METHODS=["files.list","definitions.list","entries.list","productMetafields.inspect"] as const;
const key=(x:unknown)=>typeof x==="string"&&/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,127}$/.test(x);
export function validContentInput(method:ContentMethod|DiscoveryMethod,input:Record<string,unknown>):boolean{
 if(isShopifyProductPageMethod(method)){
  const selector=method==="products.search"?"query":method==="collections.products"?"handle":null;
  const allowed=["first","after",...(selector?[selector]:[])];
  if(Object.keys(input).some(k=>!allowed.includes(k)))return false;
  if(input.first!==undefined&&(!Number.isSafeInteger(input.first)||Number(input.first)<1||Number(input.first)>25))return false;
  if(input.after!==undefined&&input.after!==null&&(typeof input.after!=="string"||!input.after.length||input.after.length>1024||/[\x00-\x1f\x7f]/.test(input.after)))return false;
  if(method==="products.search"&&(typeof input.query!=="string"||input.query!==input.query.trim()||!input.query.length||input.query.length>256||/[\x00-\x1f\x7f]/.test(input.query)))return false;
  if(method==="collections.products"&&(typeof input.handle!=="string"||input.handle.length>256||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.handle)))return false;
  return true;
 }
 const allowed=(method==="metafields.get"||method==="productMetafields.inspect")?["id","namespace","key"]:method==="metaobjects.list"||method==="entries.list"?["first","after","type"]:["first","after"];
 if(Object.keys(input).some(k=>!allowed.includes(k)))return false;
 if(method==="metafields.get"||method==="productMetafields.inspect")return typeof input.id==="string"&&/^gid:\/\/shopify\/Product\/\d{1,30}$/.test(input.id)&&key(input.namespace)&&key(input.key);
 if((method==="metaobjects.list"||method==="entries.list")&&!key(input.type))return false;
 return (input.first===undefined||(Number.isInteger(input.first)&&Number(input.first)>=1&&Number(input.first)<=20))&&(input.after===undefined||input.after===null||(typeof input.after==="string"&&input.after.length>0&&input.after.length<=1024&&!/[\x00-\x1f\x7f]/.test(input.after)));
}
