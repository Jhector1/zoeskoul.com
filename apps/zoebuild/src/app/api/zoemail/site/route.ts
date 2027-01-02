import {timingSafeEqual} from "node:crypto";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {platformPublicHostname} from "@zoeskoul/hosting-core/hostedDomainRedirectPolicy";
import {HOSTED_DEV_DOMAIN} from "@zoeskoul/hosting-core/reservation";
import {productionHostedConfig} from "@/lib/build/hostedProductionPolicy";
import {projectHostedProductionRouteGrants} from "@/lib/build/hostedProductionRouteGrant";
import {previewMail} from "@/lib/build/applicationMail";

// Only the private ingress supplies the site and proof. A hostname reservation
// may narrow the grant query, but cannot authorize a request.
export async function POST(req:Request){
  const deny=()=>new Response(null,{status:403,headers:{"Cache-Control":"no-store"}});
  try{
    const site=req.headers.get("x-zoemail-site")??"";
    const proof=req.headers.get("x-zoemail-site-proof")??"";
    const key=process.env.ZOEMAIL_SITE_INGRESS_KEY;
    if(process.env.ZOEMAIL_DIRECTORY_ENABLED!=="1" || !key || !/^[a-f0-9]{64}$/.test(key) ||
       [process.env.AUTH_SECRET,process.env.ZOEMAIL_DIRECTORY_GATEWAY_KEY,process.env.ZOEMAIL_DIRECTORY_AI_KEY].includes(key) ||
       !/^[a-f0-9]{64}$/.test(proof) || !timingSafeEqual(Buffer.from(key),Buffer.from(proof)) ||
       !/^[a-z0-9.-]{1,253}$/.test(site) || req.headers.get("origin")!=="https://"+site ||
       req.headers.get("sec-fetch-site")!=="same-origin" || new URL(req.url).search ||
       ["cookie","authorization","forwarded"].some(name=>req.headers.has(name)))return deny();
    const config=productionHostedConfig(process.env);
    if(!config)return deny();
    const platform=site.endsWith("."+config.domain);
    const binding=platform?await prisma.buildHostedHostname.findUnique({
      where:{hostname:site.slice(0,-config.domain.length)+HOSTED_DEV_DOMAIN},select:{buildProjectId:true}
    }):await prisma.buildCustomDomain.findUnique({where:{hostname:site},select:{buildProjectId:true}});
    const id=binding?.buildProjectId;
    if(!id)return deny();
    const current=async()=>{
      const rows=await projectHostedProductionRouteGrants(prisma,process.env,undefined,id);
      const grant=rows[0];
      if(rows.length!==1 || grant.projectId!==id || grant.expiresAtMs<=Date.now() ||
        (platform?platformPublicHostname(grant.hostname,config.domain)!==site:!grant.customHostnames.includes(site)) ||
        grant.redirectCustomHostname===site || grant.domainRedirects?.some(([from])=>from===(platform?grant.hostname:site)))throw Error();
      return grant;
    };
    const grant=await current();
    return await previewMail(req,id,grant.ownerId,async()=>{
      const latest=await current();
      if(latest.fence!==grant.fence || latest.ownerId!==grant.ownerId || latest.deploymentId!==grant.deploymentId)throw Error();
    });
  }catch{return deny();}
}
