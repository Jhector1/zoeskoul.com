import { promises as fs } from "node:fs";
import { createServer, createConnection } from "node:net";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { openStandalonePostgresRelay } from "./standalonePostgresRelay.js";

it("holds the exact mounted socket during an unavailable check and removes it on revocation",async()=>{
  const workspace=await fs.mkdtemp(path.join(await fs.realpath("/tmp"),"pg-relay-"));
  const upstream=path.join(workspace,".zb-db-upstream");
  const root=path.join(workspace,"relay");
  await Promise.all([fs.mkdir(upstream,{mode:0o700}),fs.mkdir(root,{mode:0o700})]);
  await Promise.all([workspace,upstream,root].map(dir=>fs.chown(dir,process.getuid!(),process.getgid!())));
  let upstreamDials=0;
  const server=createServer(client=>{upstreamDials++;client.destroy();});
  const socket=path.join(upstream,"postgres.sock");
  await new Promise<void>((resolve,reject)=>server.once("error",reject).listen(socket,resolve));
  await fs.chown(socket,process.getuid!(),process.getgid!());
  await fs.chmod(socket,0o600);
  let decision:"allowed"|"unavailable"|"denied"="allowed";
  const database="zb_"+"a".repeat(40);
  const relay=await openStandalonePostgresRelay({root,target:{database,username:database+"_r",host:"127.0.0.1",port:5432,caPem:"-----BEGIN CERTIFICATE-----",purpose:"runtime",transport:"private-unix"},leaseMs:10_000,renewOnAuthorization:true,authorize:async()=>{
    if(decision==="unavailable")throw Error("timeout");
    return decision==="allowed";
  }});
  try{
    const filename=path.join(relay.directory,".s.PGSQL.5432");
    const original=await fs.stat(filename);
    decision="unavailable";
    await vi.waitFor(()=>expect(relay.isAvailable()).toBe(false),{timeout:2000});
    expect(relay.isOpen()).toBe(true);
    expect((await fs.stat(filename)).ino).toBe(original.ino);
    // A real, well-formed startup packet cannot reach the upstream during suspension.
    const fields=Buffer.from(`user\0${database}_r\0database\0${database}\0\0`);
    const packet=Buffer.alloc(8+fields.length);
    packet.writeUInt32BE(packet.length,0);packet.writeUInt32BE(196608,4);fields.copy(packet,8);
    await new Promise<void>((resolve,reject)=>{
      const client=createConnection(filename);
      const timeout=setTimeout(()=>{client.destroy();reject(Error("suspended relay did not close"));},2000);
      client.on("error",()=>{});
      client.once("close",()=>{clearTimeout(timeout);resolve();});
      client.once("connect",()=>client.write(packet));
    });
    expect(upstreamDials).toBe(0);
    decision="allowed";
    await vi.waitFor(()=>expect(relay.isAvailable()).toBe(true),{timeout:2000});
    expect((await fs.stat(filename)).ino).toBe(original.ino);
    decision="denied";
    await vi.waitFor(()=>expect(relay.isOpen()).toBe(false),{timeout:2000});
    await relay.close();
    await expect(fs.stat(filename)).rejects.toMatchObject({code:"ENOENT"});
  }finally{
    await relay.close();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await fs.rm(workspace,{recursive:true,force:true});
  }
},10000);


it("fences in-flight stale authorization while preserving the mounted listener across a revision",async()=>{
 const workspace=await fs.mkdtemp(path.join(await fs.realpath("/tmp"),"pg-epoch-"));
 const root=path.join(workspace,"relay"),upstream=path.join(workspace,".zb-db-upstream");
 const server=createServer(client=>client.destroy());const socket=path.join(upstream,"postgres.sock");
 try{
   await fs.mkdir(root,{mode:0o700});await fs.mkdir(upstream,{mode:0o700});
   // BSD/macOS may inherit the directory group rather than the process GID.
   // Normalize only the private fixture, just as the runtime provisioning does.
   for(const dir of [workspace,root,upstream]){
     await fs.chown(dir,process.getuid!(),process.getgid!());
     await fs.chmod(dir,0o700);
   }
   await new Promise<void>((resolve,reject)=>server.once("error",reject).listen(socket,resolve));
   await fs.chown(socket,process.getuid!(),process.getgid!());await fs.chmod(socket,0o600);
   let release!:(value:boolean)=>void,started=false,hold=false;
   const database="zb_"+"a".repeat(40);
   const relay=await openStandalonePostgresRelay({root,target:{database,username:database+"_r",host:"127.0.0.1",port:5432,caPem:"-----BEGIN CERTIFICATE-----",purpose:"runtime",transport:"private-unix"},leaseMs:10_000,renewOnAuthorization:true,authorize:async()=>{
     if(hold){started=true;return new Promise<boolean>(resolve=>release=resolve);}return true;
   }});
   try{
     const filename=path.join(relay.directory,".s.PGSQL.5432"),before=await fs.stat(filename);
     hold=true;await vi.waitFor(()=>expect(started).toBe(true),{timeout:2000});
     expect(relay.suspendForRevision()).toBe(true);expect(relay.isAvailable()).toBe(false);
     hold=false;expect(await relay.resumeAfterRevision()).toBe(true);
     release(false);await new Promise(resolve=>setTimeout(resolve,30));
     expect(relay.isAvailable()).toBe(true);expect(relay.isOpen()).toBe(true);
     expect((await fs.stat(filename)).ino).toBe(before.ino);
   }finally{release?.(false);await relay.close();}
 }finally{
   try{if(server.listening)await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
   finally{await fs.rm(workspace,{recursive:true,force:true});}
 }
},10000);

it("admits a slow fresh publication authorization but rejects revocation without renewal",async()=>{
 const workspace=await fs.mkdtemp(path.join(await fs.realpath("/tmp"),"pg-pub-"));
 const root=path.join(workspace,"relay"),upstream=path.join(workspace,".zb-db-upstream");
 const socket=path.join(upstream,"postgres.sock"),database="zb_"+"a".repeat(40);
 const server=createServer(client=>client.destroy());
 try{
  await fs.mkdir(root,{mode:0o700});await fs.mkdir(upstream,{mode:0o700});
  for(const dir of [workspace,root,upstream])await fs.chown(dir,process.getuid!(),process.getgid!());
  await new Promise<void>((resolve,reject)=>server.once("error",reject).listen(socket,resolve));
  await fs.chown(socket,process.getuid!(),process.getgid!());await fs.chmod(socket,0o600);
  let checks=0;
  const base={root,target:{database,username:database+"_r",host:"127.0.0.1",port:5432,caPem:"-----BEGIN CERTIFICATE-----",purpose:"runtime" as const,transport:"private-unix" as const},leaseMs:15_000,authorize:async()=>{checks++;if(checks===1){await new Promise(resolve=>setTimeout(resolve,2200));return true;}return false;}};
  await expect(openStandalonePostgresRelay({...base,publicationRuntime:true,renewOnAuthorization:true})).rejects.toThrow("APP_DATABASE_RELAY_PUBLICATION_POLICY_DENIED");
  const relay=await openStandalonePostgresRelay({...base,publicationRuntime:true});
  try{
   expect(relay.isOpen()).toBe(true);
   await vi.waitFor(()=>expect(relay.isOpen()).toBe(false),{timeout:2500});
   expect(checks).toBe(2);
  }finally{await relay.close();}
 }finally{
  try{if(server.listening)await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
  finally{await fs.rm(workspace,{recursive:true,force:true});}
 }
},10000);
