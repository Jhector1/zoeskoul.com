export const SHOPIFY_PERMISSION_GROUPS=["content_read","metaobject_write","product_metadata_write","file_publish"] as const;
export type ShopifyPermissionGroup=(typeof SHOPIFY_PERMISSION_GROUPS)[number];
export function parseShopifyPermissionPlan(value:unknown):ShopifyPermissionGroup[]|null{
 if(!Array.isArray(value)||value.length>SHOPIFY_PERMISSION_GROUPS.length||value.some(v=>!SHOPIFY_PERMISSION_GROUPS.includes(v)))return null;
 if(new Set(value).size!==value.length)return null;
 return SHOPIFY_PERMISSION_GROUPS.filter(v=>value.includes(v));
}
export function shopifyPermissionFlags(plan:readonly ShopifyPermissionGroup[]){return {contentAccess:plan.includes("content_read")||plan.includes("metaobject_write"),metaobjectWriteAccess:plan.includes("metaobject_write"),productMetadataAccess:plan.includes("product_metadata_write"),filePublishAccess:plan.includes("file_publish")};}
