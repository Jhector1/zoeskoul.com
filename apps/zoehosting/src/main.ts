import {registerHooks} from "node:module";
import {pathToFileURL} from "node:url";
import {prisma} from "@zoeskoul/db";
import {api} from "./http/api";
import {secret} from "@zoeskoul/hosting-client/client";
import {secret as storageSecret} from "@zoeskoul/storage-client/protocol";

const marker=pathToFileURL(require.resolve("next/dist/compiled/server-only/empty.js")).href;
registerHooks({resolve(specifier,context,next){
 return specifier==="server-only"?{url:marker,shortCircuit:true}:next(specifier,context);
}});
async function main(){
 const mode=process.env.ZOEHOSTING_PROCESS;
 if(mode!=="api"&&mode!=="worker")throw Error("HOSTING_MODE");
 if(Object.keys(process.env).some(k=>/R2_|^AWS_|^OPENAI_|^STRIPE_|^ZOESTORAGE_(BUILD|AI)_SECRET|^AUTH_SECRET/.test(k)))
  throw Error("HOSTING_CREDENTIAL_SCOPE");
 const url=new URL(process.env.DATABASE_URL??"");
 if(url.protocol!=="postgresql:"||url.username!=="zoehosting_"+mode||!url.password||url.search||url.hash)
  throw Error("HOSTING_DATABASE_SCOPE");
 const {productionHostedConfig}=require("./authority/hostedProductionPolicy") as typeof import("./authority/hostedProductionPolicy");
 if(!productionHostedConfig(process.env))throw Error("HOSTING_CONFIGURATION");
 let close:()=>Promise<void>;
 if(mode==="api"){
  if(process.env.ZOESTORAGE_HOSTING_SECRET)throw Error("HOSTING_CREDENTIAL_SCOPE");
  const service=require("./authority/service") as typeof import("./authority/service");
  const http=api(secret(),service);
  http.server.listen(8079,process.env.ZOEHOSTING_BIND==="private"?"0.0.0.0":"127.0.0.1");
  close=()=>new Promise(resolve=>{http.server.once("close",resolve);http.drain()});
 }else{
  if(process.env.ZOEHOSTING_BUILD_SECRET||process.env.ZOEBUILD_PUBLICATION_STORAGE_MODE!=="remote"||
     process.env.ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT!=="1")throw Error("HOSTING_WORKER_SCOPE");
  storageSecret("hosting");
  const worker=require("./publication/hostedPublicationCommand") as typeof import("./publication/hostedPublicationCommand");
  const running=worker.startHostedPublicationSupervisor(prisma);
  close=()=>running.stop();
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
