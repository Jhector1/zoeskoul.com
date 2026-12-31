import {spawn} from "node:child_process";
import {once} from "node:events";
import assert from "node:assert/strict";
import {endpoint,signed,secret} from "@zoeskoul/hosting-client/client";
import {projectId,secret as approval,specification,withSignedLock} from "../../packages/build-preparation/src/tanstackTestFixtures";
import {prisma} from "@zoeskoul/db";

async function run(){
 const url=new URL(process.env.DATABASE_URL!);
 assert.equal(url.host,"127.0.0.1:58439");
 assert.equal(url.pathname,"/zoe_fresh_hosting01");
 const scope={ownerId:"hosting-owner",projectId};
 if(process.argv[2]==="seed"){
  assert.equal(url.username,"hosting_test");
  await prisma.user.create({data:{id:scope.ownerId,roles:["admin"]}});
  const cp=await prisma.codeProject.create({data:{ownerId:scope.ownerId,title:"Hosting test",language:"web",currentVersion:1,workspace:JSON.parse(JSON.stringify(withSignedLock()))}});
  await prisma.buildProject.create({data:{id:projectId,codeProjectId:cp.id,stackId:"tanstack-start-v1",specification:JSON.parse(JSON.stringify(specification))}});
  return;
 }
 assert.equal(url.username,"zoehosting_api");
 const base="http://127.0.0.1:8079";
 const proof=()=>signed({ownerId:"owner-test",projectId:"project-test"},{op:"history"},secret());
 const send=async(init:ReturnType<typeof proof>)=>{
  const result=await fetch(base+endpoint,{...init,method:"POST",signal:AbortSignal.timeout(5000)});
  await result.text();
  return result.status;
 };
 const original=proof();
 const before=await prisma.zoeHostingNonce.count();
 for(let pass=0;pass<2;pass++){
  const child=spawn(process.execPath,["--import","tsx","src/main.ts"],{stdio:["ignore","ignore","inherit"],env:{
   PATH:process.env.PATH,HOME:process.env.HOME,DATABASE_URL:url.href,ZOEHOSTING_BUILD_SECRET:secret(),
   ZOEBUILD_DEPENDENCY_APPROVAL_SECRET:approval,NODE_ENV:"production",ZOEHOSTING_PROCESS:"api",
   ZOEBUILD_HOSTED_FENCED_PRODUCTION:"1",ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY:"1",
   ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN:"https://example.site",ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN:"https://build.example.com"}});
  try{
   let ready=false;
   for(let i=0;i<150&&child.exitCode===null;i++){
    await new Promise(r=>setTimeout(r,200));
    try{ready=(await fetch(base+"/ready")).status===204}catch{}
    if(ready)break;
   }
   assert(ready);
   if(pass===1){
    assert.equal(await send(original),409);
    const invoke=(command:Parameters<typeof signed>[1])=>send(signed(scope,command,secret()));
    assert.equal(await invoke({op:"history"}),200);
    assert.equal(await send(signed({...scope,ownerId:"wrong-owner"},{op:"history"},secret())),403);
    assert.equal(await invoke({op:"publish",sourceVersion:2}),409);
    const start=performance.now();
    const concurrent=await Promise.all([1,2].map(()=>invoke({op:"publish",sourceVersion:1})));
    assert.deepEqual(concurrent,[202,202]);
    const where={buildProjectId:projectId,operation:"deploy" as const};
    const [row,...duplicates]=await prisma.buildRun.findMany({where});
    assert.equal(duplicates.length,0);assert.equal(row.status,"queued");assert.equal(row.sourceVersion,1);
    console.log(JSON.stringify({twoConcurrentAdmissionsMs:performance.now()-start}));
    const operationId=(row.meta as {operationId:string}).operationId;
    assert.equal(await invoke({op:"cancel",operationId:"wrong-operation"}),409);
    assert.equal(await invoke({op:"cancel",operationId}),200);
    assert.equal(await invoke({op:"cancel",operationId}),200);
    assert.equal((await prisma.buildRun.findFirstOrThrow({where})).status,"canceled");
    console.log("OWNED_ADMISSION_AND_CANCELLATION=PASS");
    // Each pair races on one source. Cancel the winning queued command
    // between samples so all samples include actual durable writes.
    const samples:number[]=[];
    const measured=performance.now();
    let last=operationId;
    for(let i=0;i<100;i++){
     const start=performance.now();
     const statuses=await Promise.all([invoke({op:"publish",sourceVersion:1}),invoke({op:"publish",sourceVersion:1})]);
     samples.push(performance.now()-start);
     assert.deepEqual(statuses,[202,202]);
     const [next,...other]=await prisma.buildRun.findMany({where});
     assert.equal(other.length,0);
     assert.equal(next.status,"queued");
     const id=(next.meta as {operationId:string}).operationId;
     assert.notEqual(id,last);
     last=id;
     assert.equal(await invoke({op:"cancel",operationId:id}),200);
    }
    const seconds=(performance.now()-measured)/1000;
    const connections=await prisma.$queryRaw<Array<{count:number}>>`SELECT count(*)::int AS count FROM pg_stat_activity WHERE usename=current_user`;
    samples.sort((a,b)=>a-b);
    console.log(JSON.stringify({privatePairedAdmissionMs:[samples[49],samples[94],samples[98]],
      n:samples.length,concurrency:2,cyclesPerSecond:samples.length/seconds,apiConnectionsAtEnd:connections[0].count}));
    continue;
   }
   assert.equal(await prisma.zoeHostingNonce.count(),before);
   assert.equal(await send({...original,body:original.body.replace("owner-test","owner-fake")}),403);
   const results=await Promise.all([send(original),send(original)]);
   assert.deepEqual(results.sort(),[403,409]);
   const times:number[]=[];
   for(let i=0;i<25;i++)await Promise.all(Array.from({length:4},async()=>{
    const start=performance.now();
    assert.equal(await send(proof()),403);
    times.push(performance.now()-start);
   }));
   times.sort((a,b)=>a-b);
   assert.equal(await prisma.zoeHostingNonce.count({where:{expires:{gt:new Date()}}})>=101,true);
   console.log(JSON.stringify({deniedControlMs:[times[49],times[94],times[98]],n:100,concurrency:4}));
  }finally{
   if(child.exitCode===null){const done=once(child,"exit");child.kill("SIGTERM");await done}
  }
 }
 console.log("API_REPLAY_AFTER_RESTART=PASS");
}
run().finally(()=>prisma.$disconnect());
