import {withAuthority} from "@zoeskoul/platform-server/payment/admission";
import {unavailable} from "@zoeskoul/platform-server/payment";
import {storeWebhook} from "@/lib/commerce/paymentService";
import {configureStore} from "@/lib/billing/merchantPayment";
import {readBoundedRequestBody} from "@/lib/commerce/readBoundedRequestBody";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {createPrismaBuildProjectReader} from "@/lib/build/readBuildProjects";
import {getBuildProjectCommand} from "@zoeskoul/build-application";
import {prisma} from "@zoeskoul/platform-server/prisma";
export const runtime="nodejs";
export const dynamic="force-dynamic";
type Context={params:Promise<{buildProjectId:string;environment:string}>};
export async function POST(req:Request,ctx:Context){
  try{
    const {buildProjectId,environment}=await ctx.params;
    return await withAuthority("merchant","product",owner=>owner==="delegate"?
      storeWebhook(req,buildProjectId,environment):Promise.resolve(unavailable()),environment);
  }catch{return unavailable()}
}
export async function PUT(req:Request,ctx:Context){
  if(req.headers.get("origin")!==new URL(req.url).origin)return Response.json({ok:false,code:"BUILD_ORIGIN_INVALID"},{status:403});
  const {buildProjectId,environment}=await ctx.params;
  if(!buildProjectId||!["test","live"].includes(environment))return new Response(null,{status:404});
  try{
    const access=await loadCurrentBuildAccessSnapshot(req);
    if(!access.userId)return new Response(null,{status:401});
    await getBuildProjectCommand({access,buildProjectId,reader:createPrismaBuildProjectReader(prisma)});
  }catch{return new Response(null,{status:403})}
  const bytes=await readBoundedRequestBody(req,16384);
  if(!bytes)return Response.json({ok:false,code:"STRIPE_WEBHOOK_CONFIG_TOO_LARGE"},{status:413});
  let value:unknown;
  try{value=JSON.parse(Buffer.from(bytes).toString("utf8")).webhookSecret}catch{return new Response(null,{status:400})}
  try{
    const store=await prisma.commerceStore.findUniqueOrThrow({where:{buildProjectId},select:{id:true}});
    return await configureStore(req,buildProjectId,store.id,environment,"webhook",value);
  }catch{return unavailable()}
}
