import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {existsSync,mkdirSync,mkdtempSync,realpathSync,rmSync,appendFileSync} from "node:fs";
import {createRequire} from "node:module";
import {join} from "node:path";
import {expect,it} from "vitest";
import {createAppDatabasePlan,provisionIndependentDatabase,fenceIndependentVerificationDatabase,type AdminConnect} from "@zoeskoul/db";
import {observeFencedVerificationMigrationHistory} from "./standaloneVerificationMigrationJournal";

// Explicit, disposable Unix-socket cluster only. No application DATABASE_URL,
// platform PostgreSQL, Docker, remote host, or existing data directory is used.
const enabled=process.env.ZOEBUILD_MIGRATION_RECOVERY_ACCEPTANCE==="DISPOSABLE_LOCAL_ONLY";
it.runIf(enabled)("fences actual independent PostgreSQL roles and retains absent, complete and interrupted migration histories",async()=>{
 if(process.getuid?.()===0)throw Error("DISPOSABLE_POSTGRES_NONROOT_REQUIRED");
 const bin=execFileSync("python3",["-B",fileURLToPath(new URL("../../../../../packages/db/scripts/postgres-policy.py",import.meta.url)),"discover"],{encoding:"utf8",timeout:15000}).trim();
 for(const name of ["initdb","pg_ctl"])if(!existsSync(join(bin,name)))throw Error("DISPOSABLE_POSTGRES_BINARY_MISSING");
 const req=createRequire(import.meta.url),pg=createRequire(req.resolve("@zoeskoul/db"))("pg") as {Client:new(options:Record<string,unknown>)=>{connect:()=>Promise<void>;query:(sql:string,values?:unknown[])=>Promise<{rows:Record<string,unknown>[]}>;end:()=>Promise<void>}};
 const root=realpathSync(mkdtempSync("/tmp/zb-mig-rec.")),data=join(root,"data"),socket=join(root,"sock"),port=55440,user="zb_migration_recovery_acceptance";
 mkdirSync(socket,{mode:0o700});
 const run=(name:string,args:string[])=>execFileSync(join(bin,name),args,{env:{PATH:`${bin}:/usr/bin:/bin`,HOME:process.env.HOME??root,LC_ALL:"C",NODE_ENV:"test"},stdio:"pipe",timeout:45_000});
 let sid:string|undefined;
 const connect:AdminConnect=async(database,work)=>{
  // The socket and data directory are unique to this test and are not inherited.
  const client=new pg.Client({host:socket,port,user,database,password:"",ssl:false,connectionTimeoutMillis:5000,statement_timeout:15000});
  await client.connect();
  try{
   const result=await client.query("SELECT current_database() AS db, current_user AS role, current_setting('data_directory') AS directory, inet_server_addr() IS NULL AS local, current_setting('listen_addresses')='' AS private, system_identifier::text AS sid FROM pg_control_system()");
   const row=result.rows[0];
   if(result.rows.length!==1||row?.db!==database||row?.role!==user||row?.directory!==data||row?.local!==true||row?.private!==true||typeof row.sid!=="string"||(sid!==undefined&&row.sid!==sid))throw Error("DISPOSABLE_POSTGRES_IDENTITY_REFUSED");
   sid=row.sid;
   return await work({query:async(sql,values)=>client.query(sql,values)});
  }finally{await client.end();}
 };
 try{
  run("initdb",["-D",data,"-U",user,"-A","trust","--no-locale"]);
  appendFileSync(join(data,"postgresql.conf"),`\nlisten_addresses = ''\nport = ${port}\nunix_socket_directories = '${socket}'\nunix_socket_permissions = 0700\n`);
  run("pg_ctl",["-D",data,"-l",join(root,"postgres.log"),"-w","start"]);
  await connect("postgres",async session=>{
   for(const name of ["postgres","template0","template1"])await session.query(`REVOKE CONNECT ON DATABASE "${name}" FROM PUBLIC`);
  });
  if(!sid)throw Error("DISPOSABLE_POSTGRES_IDENTITY_REFUSED");
  const fence={applicationSystemId:sid,platformSystemId:sid==="1"?"2":"1",maintenanceDatabase:"postgres"},admin={connect,fence};
  const history=[{name:"init",checksum:"e".repeat(64)}];
  for(const state of ["absent","matching","other"] as const){
   const plan=createAppDatabasePlan("recovery-fixture","verification");
   await provisionIndependentDatabase(connect,fence,plan);
   if(state!=="absent")await connect(plan.database,async session=>{
    await session.query(`SET ROLE "${plan.migrationRole}"`);
    await session.query('CREATE TABLE public._prisma_migrations (migration_name text, checksum text, finished_at timestamptz, rolled_back_at timestamptz)');
    await session.query('INSERT INTO public._prisma_migrations VALUES ($1,$2,$3,NULL)',[history[0]!.name,history[0]!.checksum,state==="matching"?new Date():null]);
    await session.query('CREATE TABLE public.retained_fixture (id integer PRIMARY KEY)');
    await session.query('INSERT INTO public.retained_fixture VALUES (7)');
   });
   const observe=()=>observeFencedVerificationMigrationHistory(admin,{projectId:plan.projectId,allocationId:plan.allocationId,database:plan.database,history});
   await expect(observe()).rejects.toThrow();
   await fenceIndependentVerificationDatabase(connect,fence,plan);
   expect(await observe()).toBe(state);
   await fenceIndependentVerificationDatabase(connect,fence,plan);
   expect(await observe()).toBe(state);
   // Both old login identities are denied even with the test's local trust auth.
   for(const role of [plan.migrationRole,plan.runtimeRole]){
    const client=new pg.Client({host:socket,port,user:role,database:plan.database,password:"",ssl:false,connectionTimeoutMillis:3000});
    try{await expect(client.connect()).rejects.toThrow();}finally{await client.end();}
   }
   await connect(plan.database,async session=>{
    if(state!=="absent")expect((await session.query('SELECT id FROM public.retained_fixture')).rows).toEqual([{id:7}]);
    else expect((await session.query("SELECT to_regclass('public._prisma_migrations') IS NULL AS absent")).rows).toEqual([{absent:true}]);
   });
   console.log(`DISPOSABLE_MIGRATION_RECOVERY_${state.toUpperCase()}=PASS`);
  }
  console.log("MIGRATION_RECOVERY_POSTGRES_ACCEPTANCE=PASS NO_EXISTING_DATABASE_ACCESS=YES");
 }finally{
  if(existsSync(join(data,"postmaster.pid")))run("pg_ctl",["-D",data,"-m","fast","-w","stop"]);
  rmSync(root,{recursive:true,force:true});
 }
},120_000);
