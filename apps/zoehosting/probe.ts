import {spawn} from "node:child_process";
import {once} from "node:events";
import assert from "node:assert/strict";
import {endpoint,signed,secret} from "@zoeskoul/hosting-client/client";
import {prisma} from "@zoeskoul/db";

async function run(){
 const url=new URL(process.env.DATABASE_URL!);
 assert.equal(url.host,"127.0.0.1:58439");
 assert.equal(url.pathname,"/zoe_fresh_hosting01");
 const base="http://127.0.0.1:8079";
 const proof=()=>signed({ownerId:"owner-test",projectId:"project-test"},{op:"history"},secret());
 const send=async(init:ReturnType<typeof proof>)=>{
  const result=await fetch(base+endpoint,{...init,method:"POST",signal:AbortSignal.timeout(5000)});
  await result.text();
  return result.status;
 };
 const original=proof();
 assert.equal(await prisma.zoeHostingNonce.count(),0);
 for(let pass=0;pass<2;pass++){
  const child=spawn(process.execPath,["--import","tsx","src/main.ts"],{stdio:["ignore","ignore","inherit"]});
  try{
   let ready=false;
   for(let i=0;i<150&&child.exitCode===null;i++){
    await new Promise(r=>setTimeout(r,200));
    try{ready=(await fetch(base+"/ready")).status===204}catch{}
    if(ready)break;
   }
   assert(ready);
   if(pass===1){assert.equal(await send(original),409);continue}
   assert.equal(await prisma.zoeHostingNonce.count(),0);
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
   assert.equal(await prisma.zoeHostingNonce.count(),101);
   console.log(JSON.stringify({deniedControlMs:[times[49],times[94],times[98]],n:100,concurrency:4}));
  }finally{
   if(child.exitCode===null){const done=once(child,"exit");child.kill("SIGTERM");await done}
  }
 }
 console.log("API_REPLAY_AFTER_RESTART=PASS");
}
run().finally(()=>prisma.$disconnect());
