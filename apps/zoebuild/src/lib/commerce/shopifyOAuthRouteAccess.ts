import "server-only";

import {getBuildProjectCommand,parseProjectSpecification} from "@zoeskoul/build-application";
import type {PrismaClient} from "@zoeskoul/db";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {createPrismaBuildProjectReader} from "@/lib/build/readBuildProjects";
import {canConnectShopify,hasReactCommerceCapability} from "@/lib/build/reactCommerceCapability";

export class ShopifyOAuthRouteAccessError extends Error {
  constructor(readonly status:401|404|409) {
    super("Shopify connection project is unavailable.");
    this.name="ShopifyOAuthRouteAccessError";
  }
}

export async function requireShopifyOAuthOwnedProject(client:PrismaClient,request:Request,buildProjectId:string,environment?:"test"|"live"){
  if(!buildProjectId||buildProjectId.trim()!==buildProjectId)throw new ShopifyOAuthRouteAccessError(404);
  const access=await loadCurrentBuildAccessSnapshot(request,{requireAuthority:true});
  if(!access.userId)throw new ShopifyOAuthRouteAccessError(401);
  const project=await getBuildProjectCommand({access,buildProjectId,reader:createPrismaBuildProjectReader(client,environment==="test"?{allowUncommitted:true}:undefined)});
  if(!project||!canConnectShopify(project))throw new ShopifyOAuthRouteAccessError(404);
  return {userId:access.userId,project};
}

/** Read-only: callback, Admin operations and approvals must never bootstrap. */
export async function requireShopifyOAuthOwnedStore(client:PrismaClient,request:Request,buildProjectId:string,environment?:"test"|"live"):Promise<string>{
  await requireShopifyOAuthOwnedProject(client,request,buildProjectId,environment);
  const store=await client.commerceStore.findUnique({where:{buildProjectId},select:{id:true,status:true}});
  if(!store||!(store.status==="draft"||store.status==="active"))throw new ShopifyOAuthRouteAccessError(404);
  return store.id;
}

/** Explicit, owner-authorized OAuth start only. No native provider or live route is installed.
 * Re-read owner and supported saved specification in the transaction; the unique project
 * key and skipDuplicates prevent creating two stores on concurrent authorization starts. */
export async function ensureShopifyOAuthOwnedStore(client:PrismaClient,input:Readonly<{userId:string;buildProjectId:string;environment:"test"|"live"}>):Promise<string>{
  return client.$transaction(async tx=>{
    const row=await tx.buildProject.findFirst({where:{id:input.buildProjectId,status:{not:"archived"},codeProject:{ownerId:input.userId,archivedAt:null}},select:{stackId:true,status:true,specification:true,codeProject:{select:{title:true,currentVersion:true}}}});
    if(!row||!input.userId||!canConnectShopify({...row,specification:parseProjectSpecification(row.specification)}))throw new ShopifyOAuthRouteAccessError(404);
    let store=await tx.commerceStore.findUnique({where:{buildProjectId:input.buildProjectId},select:{id:true,status:true}});
    if(!store){
      if(input.environment!=="test")throw new ShopifyOAuthRouteAccessError(409);
      await tx.commerceStore.createMany({data:[{buildProjectId:input.buildProjectId,status:"draft",name:row.codeProject.title,defaultCurrency:"USD"}],skipDuplicates:true});
      store=await tx.commerceStore.findUnique({where:{buildProjectId:input.buildProjectId},select:{id:true,status:true}});
    }
    if(!store||!(store.status==="draft"||store.status==="active"))throw new ShopifyOAuthRouteAccessError(404);
    if(input.environment==="live"&&(row.codeProject.currentVersion<=0||!hasReactCommerceCapability({...row,specification:parseProjectSpecification(row.specification)})))throw new ShopifyOAuthRouteAccessError(409);
    return store.id;
  },{isolationLevel:"Serializable"});
}
