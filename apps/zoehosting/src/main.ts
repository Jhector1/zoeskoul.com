import {createServer} from "node:http";
import {registerHooks} from "node:module";
import {pathToFileURL} from "node:url";
import {platformPostgres} from "@zoeskoul/app-config/postgres-policy";
import {prisma} from "@zoeskoul/db";
import {api} from "./http/api";
import {hostingAuthorityReady,withHostingAdmission} from "./authority/admission";
import {hostingDatabasePrivileges,hostingDatabaseUrl} from "./authority/databasePrivileges";
import {secret} from "@zoeskoul/hosting-client/client";
import {secret as storageSecret} from "@zoeskoul/storage-client/protocol";

const marker=pathToFileURL(require.resolve("next/dist/compiled/server-only/empty.js")).href;
registerHooks({resolve(specifier,context,next){
 return specifier==="server-only"?{url:marker,shortCircuit:true}:next(specifier,context);
}});
async function main(){
 const mode=process.env.ZOEHOSTING_PROCESS;
 if(mode!=="api"&&mode!=="worker")throw Error("HOSTING_MODE");
 if(Object.keys(process.env).some(k=>/R2_|^AWS_|^RUNNER_|^OPENAI_|^STRIPE_|^ZOESTORAGE_(BUILD|AI)_SECRET|^AUTH_SECRET/.test(k)))
  throw Error("HOSTING_CREDENTIAL_SCOPE");
 const url=hostingDatabaseUrl(process.env,mode);
 if(process.env.ZOEHOSTING_BIND==="private"||mode==="worker"){
  storageSecret("source");
  const systemId=process.env.ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID;
  if(url.host!==platformPostgres.hostPort||url.pathname!=="/"+platformPostgres.database||
     !systemId||!/^[1-9][0-9]{0,19}$/.test(systemId))throw Error("HOSTING_DATABASE_SCOPE");
  const [row]=await prisma.$queryRaw<Array<{ok:boolean}>>`SELECT current_database()=${platformPostgres.database}
   AND current_user=${url.username} AND session_user=current_user AND current_schema()='public'
   AND inet_server_port()=${platformPostgres.port} AND NOT pg_is_in_recovery()
   AND current_setting('server_version_num')::int/10000=${platformPostgres.major}::int
   AND (SELECT system_identifier::text=${systemId} FROM pg_control_system()) AS ok`;
  if(!row?.ok)throw Error("HOSTING_DATABASE_SCOPE");
 }
 if(!await hostingDatabasePrivileges(prisma,mode))throw Error("HOSTING_DATABASE_PRIVILEGES");
 const {productionHostedConfig}=require("./authority/hostedProductionPolicy") as typeof import("./authority/hostedProductionPolicy");
 if(!productionHostedConfig(process.env))throw Error("HOSTING_CONFIGURATION");
 let close:()=>Promise<void>;
 if(mode==="api"){
  if(process.env.ZOESTORAGE_HOSTING_SECRET)throw Error("HOSTING_CREDENTIAL_SCOPE");
  const service=require("./authority/service") as typeof import("./authority/service");
  const http=api(secret(),service);
  const abort=new AbortController();
  let timer:ReturnType<typeof setTimeout>|undefined,domainWork:Promise<void>|undefined;
  const schedule=()=>{if(!abort.signal.aborted)timer=setTimeout(()=>{domainWork=poll()},30000)};
  const poll=async()=>{
   try{
    const provider=require("./domains/cloudflareCustomHostnameProvider") as typeof import("./domains/cloudflareCustomHostnameProvider");
    const {reconcilePendingDomain}=require("./domains/hostedCustomDomain") as typeof import("./domains/hostedCustomDomain");
    const config=provider.cloudflareCustomHostnameConfig(process.env);
    if(!await hostingDatabasePrivileges(prisma,"api"))throw Error("HOSTING_DATABASE_PRIVILEGES");
    await withHostingAdmission(prisma,"private-api",async()=>{
     abort.signal.throwIfAborted();
     await reconcilePendingDomain(prisma,provider.createCloudflareCustomHostnameProvider(config,fetch,abort.signal));
    });
   }catch{console.warn("HOSTING_DOMAIN_RECONCILIATION_UNAVAILABLE")}
   finally{schedule()}
  };
  if(process.env.ZOEBUILD_CUSTOM_DOMAINS_ENABLED==="1")schedule();
  http.server.listen(8079,process.env.ZOEHOSTING_BIND==="private"?"0.0.0.0":"127.0.0.1");
  close=async()=>{abort.abort();clearTimeout(timer);await Promise.all([http.drain(),domainWork])};
 }else{
  if(process.env.ZOEHOSTING_BUILD_SECRET||process.env.ZOEBUILD_PUBLICATION_STORAGE_MODE!=="remote"||
     process.env.ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT!=="1")throw Error("HOSTING_WORKER_SCOPE");
  storageSecret("hosting");
  const {sendCommand}=require("./authority/delegation") as typeof import("./authority/delegation");
  if(!await sendCommand())throw Error("HOSTING_AUTHORITY_UNAVAILABLE");
  const worker=require("./publication/hostedPublicationCommand") as typeof import("./publication/hostedPublicationCommand");
  const running=worker.startHostedPublicationSupervisor(prisma);
  const health=createServer(async(req,res)=>{
   if(req.method!=="GET"||!["/live","/ready","/preflight"].includes(req.url??"")){res.writeHead(404).end();return}
   try{
    if(req.url!=="/live"){
     if(!await hostingDatabasePrivileges(prisma,"worker")||req.url==="/ready"&&!await hostingAuthorityReady(prisma,"private-worker")){res.writeHead(503).end();return}
     if(!await sendCommand())throw Error("HOSTING_AUTHORITY_UNAVAILABLE");
     await prisma.buildRun.findFirst({select:{id:true}});
    }
    res.writeHead(204).end();
   }catch{res.writeHead(503).end()}
  });
  health.maxConnections=4;
  health.listen(8079,"127.0.0.1");
  close=async()=>{health.close();await running.stop()};
 }
 let closing=false;
 const stop=async()=>{
  if(closing)return;
  closing=true;
  const timer=setTimeout(()=>process.exit(1),15000);
  await close();await prisma.$disconnect();clearTimeout(timer);
 };
 for(const name of ["SIGINT","SIGTERM"])process.once(name,()=>void stop());
}
main().catch(error=>{console.error("HOSTING_START_FAILED",/^HOSTING_[A-Z_]+$/.test(error?.message)?error.message:"UNAVAILABLE");process.exit(1)});
