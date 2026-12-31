// Run by rehearse.sh against the guarded, stopped-worker fixture only.
import {registerHooks} from "node:module";
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";
import {prisma} from "@zoeskoul/db";
import {withHostingAdmission} from "./src/authority/admission";
import assert from "node:assert/strict";
import {projectId,secret} from "../../packages/build-preparation/src/tanstackTestFixtures";

const marker=pathToFileURL(require.resolve("next/dist/compiled/server-only/empty.js")).href;
registerHooks({resolve(specifier,context,next){
 return specifier==="server-only"?{url:marker,shortCircuit:true}:next(specifier,context);
}});
async function benchmark(){
 const url=new URL(process.env.DATABASE_URL!);
 assert.equal(url.host,"127.0.0.1:58439");
 assert.equal(url.pathname,"/zoe_fresh_hosting01");
 assert.equal(url.username,"zoehosting_api");
 const scope={ownerId:"hosting-owner",projectId};
 assert.equal((await prisma.buildProject.findFirstOrThrow({where:{id:projectId,codeProject:{ownerId:scope.ownerId}}})).stackId,"tanstack-start-v1");
 Object.assign(process.env,{NODE_ENV:"production",ZOEBUILD_DEPENDENCY_APPROVAL_SECRET:secret,
  ZOEBUILD_HOSTED_FENCED_PRODUCTION:"1",ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY:"1",
  ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN:"https://example.site",ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN:"https://build.example.com"});
 const candidate=require("./src/publication/hostedPublicationCommand") as typeof import("./src/publication/hostedPublicationCommand");
 const baseline=require(resolve(process.argv[2],"apps/zoebuild/src/lib/build/hostedPublicationCommand.ts")) as typeof candidate;
 const samples={baseline:[] as number[],candidate:[] as number[]};
 const cpu=process.cpuUsage();
 for(let i=-5;i<500;i++){
  const order=["baseline","candidate"] as const;
  for(const label of i%2?[...order].reverse():order){
   const service=label==="baseline"?baseline:candidate;
   // Both implementations use the same current database guard and durable
   // admission. Compare the orchestration path, not two different schemas.
   await withHostingAdmission(prisma,"private-api",async()=>{
    const start=performance.now();
    const result=await service.enqueueHostedPublication(prisma,scope);
    if(i>=0)samples[label].push(performance.now()-start);
    assert.equal(result.status,"queued");
    const row=await prisma.buildRun.findUniqueOrThrow({where:{id:result.id}});
    assert(await candidate.cancelQueuedPublication(prisma,scope,(row.meta as {operationId:string}).operationId));
   });
  }
 }
 const summary=(times:number[])=>{
  times.sort((a,b)=>a-b);
  const q=(p:number)=>times[Math.ceil(times.length*p)-1];
  return {n:times.length,median:q(.5),p95:q(.95),p99:q(.99)};
 };
 console.log(JSON.stringify({baseline:summary(samples.baseline),candidate:summary(samples.candidate),
  cpuUs:process.cpuUsage(cpu),maxRSSKiB:process.resourceUsage().maxRSS}));
}
benchmark().finally(()=>prisma.$disconnect());
