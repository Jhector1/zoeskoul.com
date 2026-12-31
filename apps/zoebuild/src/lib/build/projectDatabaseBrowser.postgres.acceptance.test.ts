import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {existsSync,mkdirSync,mkdtempSync,realpathSync,rmSync,appendFileSync,readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {join} from "node:path";
import {expect,it} from "vitest";
import {createAppDatabasePlan,provisionIndependentDatabase,reconcileIndependentRuntimePrivileges,assertIndependentRuntimePrivileges,initialProductionRuntimeFenceBinding,reopenProductionRuntime,suspendProductionRuntime,observeProductionRuntimeFence,type AdminConnect,type AdminSession} from "@zoeskoul/db";
import {browseProjectDatabase,updateProjectDatabaseRecord,mutateProjectDatabaseRecord} from "./projectDatabaseBrowserQuery";
import {claimProductionRecordInsert,productionRecordInsertReceipt,settleProductionRecordInsert,settleRolledBackProductionRecordMutation,productionRecordMutationReceipt,publicationMutationGateAvailable,publicationMutationGateAllows,claimCoordinatedProductionRecordMutation,productionAllocationRecoveryBinding,recoverPendingProductionRecordMutation} from "./projectProductionRecordInsertJournal";
import {observeCrossSessionProductionTransaction,observeDetachedProductionTransaction,readProductionRecoveryCheckpoint} from "./projectProductionTransactionProof";
import type {ProductionTransactionProof} from "./projectDatabaseRecordEdit";
import {parseProductionDatabaseBrowserRequest,type DatabaseRecordInsert} from "./projectDatabaseBrowserContract";
import {formatZoeDatabaseRecordQuery,makeZoeProductionQueryCard,readZoeProductionQueryCard} from "./zoeDatabaseRecordQuery";

// Same isolated Unix-socket acceptance pattern as standaloneMigrationRecovery.
// Never reads DATABASE_URL, uses Docker, or connects to an existing cluster.
const enabled=process.env.ZOEBUILD_DATABASE_BROWSER_ACCEPTANCE==="DISPOSABLE_LOCAL_ONLY";
it.runIf(enabled)("browses actual allocated PostgreSQL tables with bounded read-only queries and restricted credentials",async()=>{
 if(process.getuid?.()===0||process.env.NODE_ENV==="production")throw Error("DISPOSABLE_POSTGRES_NONROOT_TEST_REQUIRED");
 const bin=execFileSync("python3",["-B",fileURLToPath(new URL("../../../../../packages/db/scripts/postgres-policy.py",import.meta.url)),"discover"],{encoding:"utf8",timeout:15000}).trim();
 for(const name of ["initdb","pg_ctl"])if(!existsSync(join(bin,name)))throw Error("DISPOSABLE_POSTGRES_BINARY_MISSING");
 const req=createRequire(import.meta.url),pg=createRequire(req.resolve("@zoeskoul/db"))("pg") as {Client:new(options:Record<string,unknown>)=>{connect:()=>Promise<void>;query:(sql:string,values?:unknown[])=>Promise<{rows:Record<string,unknown>[]}>;end:()=>Promise<void>}};
 const root=realpathSync(mkdtempSync("/tmp/zb-browse-pg.")),data=join(root,"data"),socket=join(root,"sock"),port=55441,user="zb_browser_acceptance";
 mkdirSync(socket,{mode:0o700});
 const run=(name:string,args:string[])=>execFileSync(join(bin,name),args,{env:{PATH:`${bin}:/usr/bin:/bin`,HOME:root,LC_ALL:"C",NODE_ENV:"test"},stdio:"pipe",timeout:45_000});
 let sid:string|undefined;
 const sessionAs=async<T,>(database:string,role:string,password:string,work:(s:AdminSession)=>Promise<T>,admin=false):Promise<T>=>{
  const client=new pg.Client({host:socket,port,user:role,database,password,ssl:false,connectionTimeoutMillis:5000,statement_timeout:15000,application_name:"zb-browser-disposable-acceptance"});
  await client.connect();
  try{
   const identity=await client.query("SELECT current_database() AS db,current_user AS role,session_user AS login,inet_server_addr() IS NULL AS local");
   expect(identity.rows).toEqual([{db:database,role,login:role,local:true}]);
   if(admin){
    const proof=await client.query("SELECT current_setting('data_directory') AS directory,current_setting('listen_addresses')='' AS private,system_identifier::text AS sid FROM pg_control_system()");
    const row=proof.rows[0];
    if(proof.rows.length!==1||row?.directory!==data||row?.private!==true||typeof row.sid!=="string"||(sid!==undefined&&row.sid!==sid))throw Error("DISPOSABLE_POSTGRES_IDENTITY_REFUSED");
    sid=row.sid;
   }
   return await work({query:(sql,values)=>client.query(sql,values)});
  }finally{await client.end();}
 };
 const connect:AdminConnect=(database,work)=>sessionAs(database,user,"",work,true);
 try{
  run("initdb",["-D",data,"-U",user,"-A","trust","--no-locale","--encoding=UTF8"]);
  appendFileSync(join(data,"postgresql.conf"),`\nlisten_addresses = ''\nport = ${port}\nunix_socket_directories = '${socket}'\nunix_socket_permissions = 0700\n`);
  run("pg_ctl",["-D",data,"-l",join(root,"postgres.log"),"-w","start"]);
  await connect("postgres",async s=>{for(const name of ["postgres","template0","template1"])await s.query(`REVOKE CONNECT ON DATABASE "${name}" FROM PUBLIC`);});
  if(!sid)throw Error("DISPOSABLE_POSTGRES_IDENTITY_REFUSED");
  const fence={applicationSystemId:sid,platformSystemId:sid==="1"?"2":"1",maintenanceDatabase:"postgres"};
  const plan=createAppDatabasePlan("browser-acceptance","development");
  await provisionIndependentDatabase(connect,fence,plan);
  const table='orders"2026',quoted='public."orders""2026"';
  await sessionAs(plan.database,plan.migrationRole,plan.migrationPassword,async s=>{
   await s.query("CREATE TABLE public._prisma_migrations (id text PRIMARY KEY)");
   await s.query("INSERT INTO public._prisma_migrations VALUES ('fixture')");
   await s.query(`CREATE TABLE ${quoted} (id integer PRIMARY KEY, name text, details jsonb, raw bytea, optional text)`);
   await s.query(`INSERT INTO ${quoted} SELECT i,repeat('x',600),jsonb_build_object('id',i),decode('aa','hex'),NULL FROM generate_series(1,25) AS i`);
   await s.query("CREATE TABLE public.insert_defaults (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL DEFAULT 'default-name', optional text)");
   await s.query("CREATE TABLE public.parent_record (id integer PRIMARY KEY, name text)");
   await s.query("CREATE TABLE public.child_record (id integer PRIMARY KEY, parent_id integer REFERENCES public.parent_record(id) ON DELETE CASCADE)");
   await s.query("INSERT INTO public.parent_record VALUES (1,'parent')");
   await s.query("INSERT INTO public.child_record VALUES (1,1)");
   await s.query('CREATE TABLE public.automatic_record (id uuid PRIMARY KEY, name text NOT NULL, parent_id integer NOT NULL REFERENCES public.parent_record(id), "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL)');
   await s.query("CREATE TABLE public.restricted (id integer PRIMARY KEY)");
   await s.query("ALTER TABLE public.restricted ENABLE ROW LEVEL SECURITY");
   await s.query(`CREATE VIEW public.order_view AS SELECT id FROM ${quoted}`);
  });
  await reconcileIndependentRuntimePrivileges(connect,fence,plan,async()=>true,async s=>{
   expect((await s.query("SELECT id FROM public._prisma_migrations")).rows).toEqual([{id:"fixture"}]);
  });
  await assertIndependentRuntimePrivileges(connect,fence,plan);
  await sessionAs(plan.database,plan.runtimeRole,plan.runtimePassword,async s=>{
   const tables=await browseProjectDatabase(s,plan,{action:"tables"});
   expect(tables).toEqual({kind:"tables",tables:[{name:"automatic_record",readable:true},{name:"child_record",readable:true},{name:"insert_defaults",readable:true},{name:table,readable:true},{name:"parent_record",readable:true},{name:"restricted",readable:false}],truncated:false});
   const page=await browseProjectDatabase(s,plan,{action:"rows",table,offset:0});
   const next=await browseProjectDatabase(s,plan,{action:"rows",table,offset:20});
   if(page.kind!=="rows"||next.kind!=="rows")throw Error("DATABASE_BROWSER_RESULT_INVALID");
   expect(page.columns.map(c=>[c.name,c.preview])).toEqual([["id",true],["name",true],["details",true],["raw",false],["optional",true]]);
   expect(page.rows).toHaveLength(20);expect(next.rows).toHaveLength(5);expect(page.more).toBe(true);expect(next.more).toBe(false);
   expect(new Set([...page.rows,...next.rows].map(row=>row[0])).size).toBe(25);
   for(const row of [...page.rows,...next.rows]){expect(row[1]).toBe("x".repeat(512));expect(JSON.parse(row[2]!)).toEqual({id:Number(row[0])});expect(row.slice(3)).toEqual([null,null]);}
   for(const name of ["_prisma_migrations","restricted","order_view",'orders"; DROP TABLE restricted;--'])await expect(browseProjectDatabase(s,plan,{action:"rows",table:name,offset:0})).rejects.toThrow();
   await expect(browseProjectDatabase(s,{...plan,database:"postgres"},{action:"tables"})).rejects.toThrow();
   const sorted=await browseProjectDatabase(s,plan,{action:"rows",table,offset:0,query:{sort:{column:"id",direction:"desc"}}});
   if(sorted.kind!=="rows")throw Error("SORT_RESULT_REQUIRED");expect(sorted.rows.map(r=>Number(r[0]))).toEqual(Array.from({length:20},(_,i)=>25-i));
   const filtered=await browseProjectDatabase(s,plan,{action:"rows",table,offset:0,query:{search:"XXX",filter:{column:"id",operator:"equals",value:"12"}}});
   if(filtered.kind!=="rows")throw Error("FILTER_RESULT_REQUIRED");expect(filtered.rows.map(r=>r[0])).toEqual(["12"]);
   const literalSearch=await browseProjectDatabase(s,plan,{action:"rows",table,offset:0,query:{search:"%_'; --"}});
   if(literalSearch.kind!=="rows")throw Error("SEARCH_RESULT_REQUIRED");expect(literalSearch.rows).toEqual([]);
   const nulls=await browseProjectDatabase(s,plan,{action:"rows",table,offset:0,query:{filter:{column:"optional",operator:"not-null"}}});if(nulls.kind!=="rows")throw Error("FILTER_RESULT_REQUIRED");expect(nulls.rows).toEqual([]);
   await expect(browseProjectDatabase(s,plan,{action:"rows",table,offset:0,query:{sort:{column:"raw",direction:"asc"}}})).rejects.toThrow();
   const compared=await browseProjectDatabase(s,plan,{action:"rows",table,offset:0,query:{filter:{column:"id",operator:"lt",value:"10"},sort:{column:"id",direction:"asc"}}});
   if(compared.kind!=="rows")throw Error("NUMERIC_QUERY_RESULT_REQUIRED");
   expect(compared.rows.map(r=>r[0])).toEqual(["1","2","3","4","5","6","7","8","9"]);expect(compared.more).toBe(false);expect(compared.editing).toBeUndefined();expect(compared.inserting).toBeUndefined();
   await expect(browseProjectDatabase(s,plan,{action:"rows",table,offset:0,query:{filter:{column:"name",operator:"lt",value:"10"}}})).rejects.toThrow();
   console.log("DATABASE_BROWSER_POSTGRES_NATURAL_QUERY_ACCEPTANCE=PASS");
   console.log("DATABASE_BROWSER_POSTGRES_QUERY_ACCEPTANCE=PASS");
   const schemaOnly=await browseProjectDatabase(s,plan,{action:"rows",table,offset:0,schemaOnly:true},{key:Buffer.alloc(32,9),authorize:async()=>true});
   if(schemaOnly.kind!=="rows")throw Error("SCHEMA_RESULT_REQUIRED");
   expect(schemaOnly.columns.map(c=>c.name)).toContain("id");expect(schemaOnly.rows).toEqual([]);expect(schemaOnly.editing).toBeUndefined();expect(schemaOnly.inserting).toBeUndefined();
   console.log("DATABASE_BROWSER_POSTGRES_SCHEMA_ACCEPTANCE=PASS");
   // Explicit chat insertion receives catalog metadata and an insertion token,
   // not existing rows. Use a separate disposable table and the same runtime role.
   const chatEditing={key:Buffer.alloc(32,9),authorize:async()=>true};
   const prepared=await browseProjectDatabase(s,plan,{action:"rows",table:"parent_record",offset:0,prepareInsert:true},chatEditing);
   if(prepared.kind!=="rows"||!prepared.inserting)throw Error("CHAT_INSERT_REFERENCE_REQUIRED");
   expect(prepared.rows).toEqual([]);expect(prepared.editing).toBeUndefined();
   expect(await mutateProjectDatabaseRecord(s,plan,{action:"insert",table:"parent_record",token:prepared.inserting.token,values:[{column:"id",value:"99"},{column:"name",value:"chat-fixture"}]},chatEditing)).toEqual({kind:"insert",changed:true});
   expect((await s.query("SELECT name FROM public.parent_record WHERE name='chat-fixture'")).rows).toEqual([{name:"chat-fixture"}]);
   await s.query("DELETE FROM public.parent_record WHERE name='chat-fixture'");
   console.log("DATABASE_BROWSER_POSTGRES_CHAT_INSERT_ACCEPTANCE=PASS");
   // Private exact-key preparation yields no row contents. It must validate
   // the actual primary key and preserve stale tuple rejection on writes.
   await s.query(`INSERT INTO ${quoted}(id,name,details) VALUES (901,'chat-target','{}')`);
   const target={action:"rows" as const,table,offset:0,prepareTarget:{keyColumn:"id",keyValue:"901"}};
   const targeted=await browseProjectDatabase(s,plan,target,chatEditing);
   if(targeted.kind!=="rows"||!targeted.target)throw Error("CHAT_TARGET_REQUIRED");
   expect(targeted.rows).toEqual([]);expect(targeted.editing).toBeUndefined();expect(targeted.inserting).toBeUndefined();
   await expect(browseProjectDatabase(s,plan,{...target,prepareTarget:{keyColumn:"name",keyValue:"chat-target"}},chatEditing)).rejects.toThrow();
   const missing=await browseProjectDatabase(s,plan,{...target,prepareTarget:{keyColumn:"id",keyValue:"902"}},chatEditing);if(missing.kind!=="rows")throw Error("CHAT_TARGET_INVALID");expect(missing.target).toBeUndefined();
   const editChat={action:"update" as const,table,token:targeted.target.token,column:"name",value:"chat-updated"};
   expect(await mutateProjectDatabaseRecord(s,plan,editChat,chatEditing)).toEqual({kind:"update",updated:true});
   expect(await mutateProjectDatabaseRecord(s,plan,editChat,chatEditing)).toEqual({kind:"update",updated:false});
   expect((await s.query(`SELECT name FROM ${quoted} WHERE id=901`)).rows).toEqual([{name:"chat-updated"}]);
   const refreshed=await browseProjectDatabase(s,plan,target,chatEditing);if(refreshed.kind!=="rows"||!refreshed.target)throw Error("CHAT_TARGET_REQUIRED");
   expect(await mutateProjectDatabaseRecord(s,plan,{action:"delete",table,token:refreshed.target.token},chatEditing)).toEqual({kind:"delete",changed:true});
   expect((await s.query(`SELECT id FROM ${quoted} WHERE id=901`)).rows).toEqual([]);
   console.log("DATABASE_BROWSER_POSTGRES_CHAT_UPDATE_DELETE_ACCEPTANCE=PASS");


   // Real typed updates use the same restricted runtime role, not a migration login.
   const editing={key:Buffer.alloc(32,9),authorize:async()=>true};
   const editable=await browseProjectDatabase(s,plan,{action:"rows",table,offset:0},editing);
   if(editable.kind!=="rows"||!editable.editing?.tokens[0])throw Error("EDIT_TOKEN_REQUIRED");
   const ref=editable.editing.tokens[0],rowId=Number(editable.rows[0]?.[0]);
   expect(editable.editing.columns).toEqual([1,2,4]);
   expect(editable.editing.complete[0]).toEqual([false,false,true,false,true]);
   const update={action:"update" as const,table,column:"optional",token:ref,value:"literal ' ; --"};
   expect(await updateProjectDatabaseRecord(s,plan,update,editing)).toEqual({kind:"update",updated:true});
   expect((await s.query(`SELECT optional FROM ${quoted} WHERE id=$1`,[rowId])).rows).toEqual([{optional:"literal ' ; --"}]);
   expect(await updateProjectDatabaseRecord(s,plan,update,editing)).toEqual({kind:"update",updated:false});
   const fresh=await browseProjectDatabase(s,plan,{action:"rows",table,offset:20},editing);
   const first=await browseProjectDatabase(s,plan,{action:"rows",table,offset:0},editing);
   const selected=[first,fresh].find(p=>p.kind==="rows"&&p.rows.some(r=>Number(r[0])===rowId));
   if(!selected||selected.kind!=="rows")throw Error("EDITED_ROW_MISSING");
   const freshToken=selected.editing?.tokens[selected.rows.findIndex(r=>Number(r[0])===rowId)];if(!freshToken)throw Error("EDIT_TOKEN_REQUIRED");
   expect(await updateProjectDatabaseRecord(s,plan,{...update,token:freshToken,value:"different allocation"},{...editing,key:Buffer.alloc(32,8)})).toEqual({kind:"update",updated:false});
   await expect(updateProjectDatabaseRecord(s,plan,{...update,token:freshToken,column:"details",value:"invalid JSON"},editing)).rejects.toThrow();
   expect(await updateProjectDatabaseRecord(s,plan,{...update,token:freshToken,column:"name",value:"short"},editing)).toEqual({kind:"update",updated:false});
   await expect(updateProjectDatabaseRecord(s,plan,{...update,token:freshToken,column:"id",value:"900"},editing)).rejects.toThrow();
   expect(await updateProjectDatabaseRecord(s,plan,{...update,token:freshToken,value:null},editing)).toEqual({kind:"update",updated:true});
   expect((await s.query(`SELECT optional FROM ${quoted} WHERE id=$1`,[rowId])).rows).toEqual([{optional:null}]);
   console.log("DATABASE_BROWSER_POSTGRES_EDIT_ACCEPTANCE=PASS");
   const addPage=await browseProjectDatabase(s,plan,{action:"rows",table,offset:20},editing);
   if(addPage.kind!=="rows"||!addPage.inserting)throw Error("INSERT_TOKEN_REQUIRED");
   const literal="x'); DELETE FROM public.restricted;--";
   const insert={action:"insert" as const,table,token:addPage.inserting.token,values:[{column:"id",value:"900"},{column:"name",value:literal},{column:"details",value:'{"created":true}'},{column:"optional",value:null}]};
   expect(await mutateProjectDatabaseRecord(s,plan,{...insert,values:[]},editing)).toEqual({kind:"insert",changed:false});
   expect(await mutateProjectDatabaseRecord(s,plan,insert,{...editing,key:Buffer.alloc(32,8)})).toEqual({kind:"insert",changed:false});
   expect(await mutateProjectDatabaseRecord(s,plan,insert,editing)).toEqual({kind:"insert",changed:true});
   expect((await s.query(`SELECT name,details,optional FROM ${quoted} WHERE id=900`)).rows).toEqual([{name:literal,details:{created:true},optional:null}]);
   await expect(mutateProjectDatabaseRecord(s,plan,insert,editing)).rejects.toThrow();
   const firstNewPage=await browseProjectDatabase(s,plan,{action:"rows",table,offset:0},editing);
   const newPage=firstNewPage.kind==="rows"&&firstNewPage.rows.some(row=>row[0]==="900")?firstNewPage:await browseProjectDatabase(s,plan,{action:"rows",table,offset:20},editing);
   if(newPage.kind!=="rows"||!newPage.editing?.deletable)throw Error("DELETE_TOKEN_REQUIRED");
   const newToken=newPage.editing.tokens[newPage.rows.findIndex(row=>row[0]==="900")];if(!newToken)throw Error("INSERTED_ROW_NOT_FOUND");
   const remove={action:"delete" as const,table,token:newToken};
   expect(await mutateProjectDatabaseRecord(s,plan,remove,{...editing,key:Buffer.alloc(32,8)})).toEqual({kind:"delete",changed:false});
   expect(await mutateProjectDatabaseRecord(s,plan,remove,editing)).toEqual({kind:"delete",changed:true});
   expect(await mutateProjectDatabaseRecord(s,plan,remove,editing)).toEqual({kind:"delete",changed:false});
   const defaults=await browseProjectDatabase(s,plan,{action:"rows",table:"insert_defaults",offset:0},editing);
   if(defaults.kind!=="rows"||!defaults.inserting)throw Error("DEFAULT_INSERT_TOKEN_REQUIRED");
   expect(await mutateProjectDatabaseRecord(s,plan,{action:"insert",table:"insert_defaults",token:defaults.inserting.token,values:[]},editing)).toEqual({kind:"insert",changed:true});
   expect((await s.query("SELECT id,name,optional FROM public.insert_defaults")).rows).toEqual([{id:1,name:"default-name",optional:null}]);
   const parent=await browseProjectDatabase(s,plan,{action:"rows",table:"parent_record",offset:0},editing);
   if(parent.kind!=="rows"||!parent.editing?.tokens[0])throw Error("PARENT_ROW_TOKEN_REQUIRED");
   expect(parent.editing.deletable).toBeUndefined();
   expect(await mutateProjectDatabaseRecord(s,plan,{action:"delete",table:"parent_record",token:parent.editing.tokens[0]},editing)).toEqual({kind:"delete",changed:false});
   expect((await s.query("SELECT count(*)::text AS n FROM public.child_record")).rows).toEqual([{n:"1"}]);
   const automatic=await browseProjectDatabase(s,plan,{action:"rows",table:"automatic_record",offset:0},editing);
   if(automatic.kind!=="rows"||!automatic.inserting)throw Error("AUTOMATIC_INSERT_REQUIRED");
   expect(automatic.inserting.columns.find(c=>c.name==="id")).toMatchObject({automatic:"uuid",required:false});
   expect(automatic.inserting.columns.find(c=>c.name==="updatedAt")).toMatchObject({automatic:"timestamp",required:false});
   expect(automatic.inserting.columns.find(c=>c.name==="parent_id")).toMatchObject({reference:true,required:true});
   const choices=await browseProjectDatabase(s,plan,{action:"rows",table:"automatic_record",offset:0,referenceColumn:"parent_id",referenceValue:"1"},editing);
   if(choices.kind!=="rows")throw Error("REFERENCE_CHOICES_REQUIRED");expect(choices.referenceChoices).toEqual({table:"parent_record",keyColumn:"id",labelColumn:"name",options:[{value:"1",label:"parent"}],selected:{value:"1",label:"parent"},more:false});
   const values=[{column:"name",value:"Auto"},{column:"parent_id",value:"1"}];
   expect(await mutateProjectDatabaseRecord(s,plan,{action:"insert",table:"automatic_record",token:automatic.inserting.token,values},editing)).toEqual({kind:"insert",changed:true});
   const stored=await s.query('SELECT id::text AS id, "createdAt"::text AS created, "updatedAt"::text AS updated FROM public.automatic_record');expect(stored.rows[0]?.id).toMatch(/^[a-f0-9-]{36}$/);expect(stored.rows[0]?.created).toBeTruthy();expect(stored.rows[0]?.updated).toBeTruthy();
   const automaticEditable=await browseProjectDatabase(s,plan,{action:"rows",table:"automatic_record",offset:0},editing);if(automaticEditable.kind!=="rows"||!automaticEditable.editing?.tokens[0])throw Error("AUTOMATIC_EDIT_REQUIRED");
   await s.query("SELECT pg_catalog.pg_sleep(0.02)");
   expect(await updateProjectDatabaseRecord(s,plan,{action:"update",table:"automatic_record",column:"name",token:automaticEditable.editing.tokens[0],value:"Changed",touchUpdatedAt:true},editing)).toEqual({kind:"update",updated:true});
   expect((await s.query('SELECT "createdAt"::text AS created, "updatedAt" > $1::timestamptz AS newer FROM public.automatic_record',[stored.rows[0]?.updated])).rows).toEqual([{created:stored.rows[0]?.created,newer:true}]);
   await expect(mutateProjectDatabaseRecord(s,plan,{action:"insert",table:"automatic_record",token:automatic.inserting.token,values:[{column:"name",value:"Invalid"},{column:"parent_id",value:"999"}]},editing)).rejects.toThrow();
   console.log("DATABASE_BROWSER_POSTGRES_AUTOMATIC_VALUES_AND_REFERENCES=PASS");
   console.log("DATABASE_BROWSER_POSTGRES_CRUD_ACCEPTANCE=PASS");
   // All rejections above must leave the original session usable.
   expect((await s.query(`SELECT count(*)::text AS n FROM ${quoted}`)).rows).toEqual([{n:"25"}]);
  });
  await connect(plan.database,async s=>{
   // Even the correct database cannot be browsed through the administrator login.
   await expect(browseProjectDatabase(s,plan,{action:"tables"})).rejects.toThrow();
   expect((await s.query("SELECT id FROM public._prisma_migrations")).rows).toEqual([{id:"fixture"}]);
  });
  await assertIndependentRuntimePrivileges(connect,fence,plan);
  // The production fixture starts NOLOGIN, and this test alone opens it using
  // the canonical verified migration path. The browser itself cannot do so.
  const production=createAppDatabasePlan(plan.projectId,"production");
  await provisionIndependentDatabase(connect,fence,production);
  expect((await observeProductionRuntimeFence(connect,fence,production)).state).toBe("suspended");
  await expect(assertIndependentRuntimePrivileges(connect,fence,production)).rejects.toThrow();
  await sessionAs(production.database,production.migrationRole,production.migrationPassword,async s=>{
   await s.query("CREATE TABLE public._prisma_migrations (id text PRIMARY KEY)");
   await s.query("INSERT INTO public._prisma_migrations VALUES ('production-fixture')");
   await s.query(`CREATE TABLE ${quoted} (id integer PRIMARY KEY, name text)`);
   await s.query(`INSERT INTO ${quoted} VALUES (701,'production-only'),(702,'second')`);
  });
  const verifyHistory=async(s:AdminSession)=>{expect((await s.query("SELECT id FROM public._prisma_migrations")).rows).toEqual([{id:"production-fixture"}]);};
  await reconcileIndependentRuntimePrivileges(connect,fence,production,async()=>true,verifyHistory,true);
  await reopenProductionRuntime(connect,fence,production,initialProductionRuntimeFenceBinding(production.projectId,production.allocationId),async()=>true,verifyHistory);
  await assertIndependentRuntimePrivileges(connect,fence,production);
  // Minimal platform-journal schema in the disposable maintenance database.
  // Actual migration SQL and unique-index behavior, not live platform access.
  await connect("postgres",async s=>{
   await s.query(`CREATE TABLE "CodeProject" (id text PRIMARY KEY,"ownerId" text,visibility text,"scopeKind" text,"archivedAt" timestamptz);
    CREATE TABLE "BuildProject" (id text PRIMARY KEY,"codeProjectId" text,"updatedAt" timestamptz,status text,"stackId" text);
    CREATE TABLE "BuildHostedActivation" ("buildProjectId" text PRIMARY KEY,generation bigint,"deploymentId" text,"activationToken" text);
    CREATE TABLE "BuildHostedPublicationOperation" (id text PRIMARY KEY,"buildProjectId" text,"requestedByOwnerId" text,action text,"expectedGeneration" bigint,"targetDeploymentId" text,"activationToken" text,"completedAt" timestamptz,"supersededBy" text);
    CREATE TABLE "BuildRun" (id text PRIMARY KEY,"buildProjectId" text,provider text,operation text,status text);`);
   await s.query(`INSERT INTO "CodeProject" VALUES ('code-fixture','fixture-owner','private','personal',NULL)`);
   await s.query(`INSERT INTO "BuildProject" VALUES ($1,'code-fixture',CURRENT_TIMESTAMP,'ready','tanstack-start-v1')`,[production.projectId]);
   await s.query(`INSERT INTO "BuildHostedActivation" VALUES ($1,1,'deployment-fixture','activation-fixture')`,[production.projectId]);
   await s.query(`INSERT INTO "BuildHostedPublicationOperation" VALUES ('committed-fixture',$1,'fixture-owner','publish',0,'deployment-fixture','activation-fixture',CURRENT_TIMESTAMP,NULL)`,[production.projectId]);
   await s.query(readFileSync(new URL("../../../../../packages/db/prisma/migrations/20261216134500_zoebuild_production_record_insert_receipt/migration.sql",import.meta.url),"utf8"));
   await s.query(readFileSync(new URL("../../../../../packages/db/prisma/migrations/20261216141000_zoebuild_production_record_rollback_outcome/migration.sql",import.meta.url),"utf8"));
   await s.query(readFileSync(new URL("../../../../../packages/db/prisma/migrations/20261216142500_zoebuild_production_record_transaction_proof/migration.sql",import.meta.url),"utf8"));
  });
  const journal={$queryRaw:async(parts:TemplateStringsArray,...values:unknown[])=>connect("postgres",async s=>(await s.query(parts.reduce((sql,part,i)=>sql+(i?`$${i}`:"")+part,""),values)).rows)} as unknown as Parameters<typeof claimProductionRecordInsert>[0];
  // Same gate SQL as the platform authority, with real independent sessions
  // in the disposable maintenance database. No production Prisma connection.
  const tagged=(session:AdminSession)=>({$queryRaw:async<T,>(parts:TemplateStringsArray,...values:unknown[]):Promise<T>=>(await session.query(parts.reduce((sql,part,i)=>sql+(i?`$${i}`:"")+part,""),values)).rows as T});
  const gateClient={$transaction:async<T,>(work:(tx:ReturnType<typeof tagged>)=>Promise<T>,options:{isolationLevel:string})=>connect("postgres",async session=>{
   expect(options.isolationLevel).toBe("Serializable");await session.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
   try{const value=await work(tagged(session));await session.query("COMMIT");return value;}catch(error){await session.query("ROLLBACK");throw error;}
  })};
  const gate=gateClient as unknown as Parameters<typeof claimCoordinatedProductionRecordMutation>[0];
  const selection={operationId:"committed-fixture",deploymentId:"deployment-fixture",generation:"1",activationToken:"activation-fixture"};
  const receiptFor=(value:string)=>productionRecordMutationReceipt({projectId:production.projectId,ownerId:"fixture-owner",key:Buffer.alloc(32,19),request:{action:"update",table,token:"fixture-row-token",column:"name",value}});
  const reserve=(r:ReturnType<typeof receiptFor>)=>claimCoordinatedProductionRecordMutation(gate,r,selection);
  const available=()=>gateClient.$transaction(tx=>publicationMutationGateAvailable(tx,production.projectId),{isolationLevel:"Serializable"});
  const first=receiptFor("first-coordinated");expect(await reserve(first)).toBe(true);expect(await available()).toBe(false);expect(await reserve(receiptFor("second-coordinated"))).toBe(false);
  await settleProductionRecordInsert(journal,first);expect(await available()).toBe(true);expect(await reserve(first)).toBe(false);
  await connect("postgres",s=>s.query(`INSERT INTO "BuildRun" VALUES ('queued-fixture',$1,'zoebuild-hosted-publication-command-v1','deploy','queued')`,[production.projectId]));
  expect(await reserve(receiptFor("queued-block"))).toBe(false);
  await connect("postgres",s=>s.query(`DELETE FROM "BuildRun" WHERE id='queued-fixture'`));
  expect(await claimCoordinatedProductionRecordMutation(gate,receiptFor("stale-generation"),{...selection,generation:"2"})).toBe(false);
  // Race both admission transactions against the shared project row. Exactly
  // one may commit a new durable intent; serialization errors are safe denial.
  const racing=receiptFor("race-coordinated");
  const publish=()=>gateClient.$transaction(async tx=>{
   if(!await publicationMutationGateAvailable(tx,production.projectId))return false;
   await tx.$queryRaw`INSERT INTO "BuildHostedPublicationOperation" VALUES ('pending-fixture',${production.projectId},'fixture-owner','unpublish',1,NULL,NULL,NULL,NULL) RETURNING id`;
   return true;
  },{isolationLevel:"Serializable"});
  const outcomes=await Promise.allSettled([reserve(racing),publish()]);
  expect(outcomes.filter(o=>o.status==="fulfilled"&&o.value===true)).toHaveLength(1);
  for(const outcome of outcomes)if(outcome.status==="rejected")expect(outcome.reason).toMatchObject({code:"40001"});
  if(outcomes[0]?.status==="fulfilled"&&outcomes[0].value){expect(await available()).toBe(false);await settleProductionRecordInsert(journal,racing);}
  else {expect(await reserve(receiptFor("pending-block"))).toBe(false);await connect("postgres",s=>s.query(`DELETE FROM "BuildHostedPublicationOperation" WHERE id='pending-fixture'`));}
  expect(await available()).toBe(true);
  console.log("DATABASE_BROWSER_POSTGRES_PUBLICATION_MUTATION_COORDINATION=PASS");
  const revocationReceipt=receiptFor("unknown-revocation-fixture");expect(await reserve(revocationReceipt)).toBe(true);
  const canPublish=()=>gateClient.$transaction(tx=>publicationMutationGateAllows(tx,production.projectId,"publish"),{isolationLevel:"Serializable"});
  expect(await canPublish()).toBe(false);
  expect(await gateClient.$transaction(async tx=>{
   if(!await publicationMutationGateAllows(tx,production.projectId,"unpublish"))return false;
   await tx.$queryRaw`INSERT INTO "BuildHostedPublicationOperation" VALUES ('emergency-fixture',${production.projectId},'fixture-owner','unpublish',1,NULL,NULL,NULL,NULL) RETURNING id`;
   return true;
  },{isolationLevel:"Serializable"})).toBe(true);
  expect(await reserve(receiptFor("revoked-mutation"))).toBe(false);expect(await canPublish()).toBe(false);
  expect((await connect("postgres",s=>s.query('SELECT state FROM "BuildProductionRecordInsertReceipt" WHERE id=$1',[revocationReceipt.id]))).rows).toEqual([{state:"dispatching"}]);
  // Dispose only this synthetic fixture. No production receipt is cleared.
  await settleRolledBackProductionRecordMutation(journal,revocationReceipt);
  await connect("postgres",s=>s.query(`DELETE FROM "BuildHostedPublicationOperation" WHERE id='emergency-fixture'`));
  expect(await available()).toBe(true);
  console.log("DATABASE_BROWSER_POSTGRES_EMERGENCY_UNPUBLISH_GATE=PASS");
  await sessionAs(production.database,production.runtimeRole,production.runtimePassword,async s=>{
   const page=await browseProjectDatabase(s,production,{action:"rows",table,offset:0,query:{filter:{column:"id",operator:"gt",value:"700"}}});
   if(page.kind!=="rows")throw Error("PRODUCTION_PAGE_REQUIRED");expect(page.rows).toEqual([["701","production-only"],["702","second"]]);expect(page.editing).toBeUndefined();expect(page.inserting).toBeUndefined();expect(page.target).toBeUndefined();
   await expect(browseProjectDatabase(s,plan,{action:"rows",table,offset:0})).rejects.toThrow();
   const context={key:Buffer.alloc(32,19),production:true as const,authorize:async()=>true,claimRowMutation:async()=>true};
   const editable=await browseProjectDatabase(s,production,{action:"rows",table,offset:0,query:{sort:{column:"id",direction:"asc"}}},context);
   if(editable.kind!=="rows"||!editable.editing?.tokens[0]||!editable.editing.tokens[1])throw Error("PRODUCTION_EDIT_REFERENCE_REQUIRED");
   expect(editable.inserting).toBeUndefined();expect(editable.editing.deletable).toBe(true);
   const commandTarget=await browseProjectDatabase(s,production,{action:"rows",table,offset:0,prepareTarget:{keyColumn:"id",keyValue:"701"}},context);
   if(commandTarget.kind!=="rows"||!commandTarget.target)throw Error("PRODUCTION_COMMAND_TARGET_REQUIRED");
   expect(commandTarget.rows).toEqual([]);expect(commandTarget.editing).toBeUndefined();expect(commandTarget.inserting).toBeUndefined();
   const change={action:"update" as const,table,token:commandTarget.target.token,column:"name",value:"changed-production"};
   expect(await mutateProjectDatabaseRecord(s,production,change,{...context,key:Buffer.alloc(32,9)})).toEqual({kind:"update",updated:false});
   await expect(mutateProjectDatabaseRecord(s,production,{action:"insert",table,token:change.token,values:[]},context)).rejects.toThrow();
   await sessionAs(production.database,production.runtimeRole,production.runtimePassword,async blocker=>{
    await blocker.query("BEGIN");try{await blocker.query("SELECT pg_advisory_xact_lock(99173621,84002)");await expect(mutateProjectDatabaseRecord(s,production,change,context)).rejects.toThrow();}finally{await blocker.query("ROLLBACK");}
   });
   let checks=0;await expect(mutateProjectDatabaseRecord(s,production,change,{...context,authorize:async()=>++checks<3})).rejects.toThrow();
   const unchanged=await browseProjectDatabase(s,production,{action:"rows",table,offset:0,query:{filter:{column:"id",operator:"equals",value:"701"}}});if(unchanged.kind!=="rows")throw Error("PRODUCTION_PAGE_REQUIRED");expect(unchanged.rows).toEqual([["701","production-only"]]);
   expect(await mutateProjectDatabaseRecord(s,production,change,context)).toEqual({kind:"update",updated:true});
   expect(await mutateProjectDatabaseRecord(s,production,change,context)).toEqual({kind:"update",updated:false});
   const remove={action:"delete" as const,table,token:editable.editing.tokens[1]};
   expect(await mutateProjectDatabaseRecord(s,production,remove,context)).toEqual({kind:"delete",changed:true});expect(await mutateProjectDatabaseRecord(s,production,remove,context)).toEqual({kind:"delete",changed:false});
   const final=await browseProjectDatabase(s,production,{action:"rows",table,offset:0});if(final.kind!=="rows")throw Error("PRODUCTION_PAGE_REQUIRED");expect(final.rows).toEqual([["701","changed-production"]]);
   const receipts=new Map<string,ReturnType<typeof productionRecordInsertReceipt>>();
   const insertion={...context,claimInsert:async(request:DatabaseRecordInsert)=>{
    const r=productionRecordInsertReceipt({projectId:production.projectId,ownerId:"fixture-owner",key:context.key,request});
    const claimed=await claimProductionRecordInsert(journal,r);if(claimed)receipts.set(request.token,r);return claimed;
   }};
   const insertedPage=await browseProjectDatabase(s,production,{action:"rows",table,offset:0,prepareInsert:true},insertion);
   if(insertedPage.kind!=="rows")throw Error("PRODUCTION_COMMAND_INSERT_REQUIRED");
   expect(insertedPage.rows).toEqual([]);expect(insertedPage.editing).toBeUndefined();expect(insertedPage.target).toBeUndefined();
   console.log("DATABASE_BROWSER_POSTGRES_PRODUCTION_COMMAND_PREPARATION=PASS");
   if(insertedPage.kind!=="rows"||!insertedPage.inserting)throw Error("PRODUCTION_INSERT_REFERENCE_REQUIRED");
   const add:DatabaseRecordInsert={action:"insert",table,token:insertedPage.inserting.token,values:[{column:"id",value:"703"},{column:"name",value:"new-production"}]};
   expect(await mutateProjectDatabaseRecord(s,production,add,insertion)).toEqual({kind:"insert",changed:true});
   await settleProductionRecordInsert(journal,receipts.get(add.token)!);
   expect(await mutateProjectDatabaseRecord(s,production,add,insertion)).toEqual({kind:"insert",changed:false});
   // The real duplicate-key failure must roll back, consume the token and
   // reopen the publication gate without touching a different allocation.
   const duplicatePage=await browseProjectDatabase(s,production,{action:"rows",table,offset:0},insertion);
   if(duplicatePage.kind!=="rows"||!duplicatePage.inserting)throw Error("PRODUCTION_INSERT_REFERENCE_REQUIRED");
   const duplicate={...add,token:duplicatePage.inserting.token};
   let reserved:ReturnType<typeof productionRecordInsertReceipt>|undefined;
   const outcomes:string[]=[];
   const reconciled={...insertion,claimInsert:async(r:DatabaseRecordInsert)=>{
    const receipt=productionRecordInsertReceipt({projectId:production.projectId,ownerId:"fixture-owner",key:context.key,request:r});
    if(!await reserve(receipt))return false;reserved=receipt;return true;
   },onOutcome:async(outcome:"committed"|"rolled_back")=>{
    if(!reserved)return;outcomes.push(outcome);
    if(outcome==="rolled_back")await settleRolledBackProductionRecordMutation(journal,reserved);
    else await settleProductionRecordInsert(journal,reserved);
   }};
   await expect(mutateProjectDatabaseRecord(s,production,duplicate,reconciled)).rejects.toMatchObject({code:"23505"});
   expect(outcomes).toEqual(["rolled_back"]);expect(reserved).toBeDefined();expect(await available()).toBe(true);
   const state=await connect("postgres",x=>x.query('SELECT state FROM "BuildProductionRecordInsertReceipt" WHERE id=$1',[reserved!.id]));expect(state.rows).toEqual([{state:"rolled_back"}]);
   reserved=undefined;expect(await mutateProjectDatabaseRecord(s,production,duplicate,reconciled)).toEqual({kind:"insert",changed:false});expect(outcomes).toEqual(["rolled_back"]);
   console.log("DATABASE_BROWSER_POSTGRES_PRODUCTION_CONFIRMED_ROLLBACK_ACCEPTANCE=PASS");
   const fresh=await browseProjectDatabase(s,production,{action:"rows",table,offset:0},insertion);if(fresh.kind!=="rows"||!fresh.inserting)throw Error("PRODUCTION_INSERT_REFERENCE_REQUIRED");
   const ambiguous={...add,token:fresh.inserting.token,values:[{column:"id",value:"704"},{column:"name",value:"unknown-result"}]};
   const receipt=productionRecordInsertReceipt({projectId:production.projectId,ownerId:"fixture-owner",key:context.key,request:ambiguous});
   expect((await Promise.all([claimProductionRecordInsert(journal,receipt),claimProductionRecordInsert(journal,receipt)])).sort()).toEqual([false,true]);
   expect(await mutateProjectDatabaseRecord(s,production,ambiguous,insertion)).toEqual({kind:"insert",changed:false});
   expect((await s.query(`SELECT id,name FROM ${quoted} ORDER BY id`)).rows).toEqual([{id:701,name:"changed-production"},{id:703,name:"new-production"}]);
   // Lost acknowledgement is not a confirmed rollback, even when a later
   // ROLLBACK returns successfully. The original insert really committed.
   const lostPage=await browseProjectDatabase(s,production,{action:"rows",table,offset:0},insertion);
   if(lostPage.kind!=="rows"||!lostPage.inserting)throw Error("PRODUCTION_INSERT_REFERENCE_REQUIRED");
   const lost={...add,token:lostPage.inserting.token,values:[{column:"id",value:"705"},{column:"name",value:"committed-without-response"}]};
   const lostSession:AdminSession={query:async(sql,values)=>{const answer=await s.query(sql,values);if(sql==="COMMIT")throw Error("LOST_COMMIT_RESPONSE");return answer;}};
   const report=()=>{throw Error("OUTCOME_MUST_NOT_BE_REPORTED");};
   await expect(mutateProjectDatabaseRecord(lostSession,production,lost,{...insertion,onOutcome:report})).rejects.toThrow("LOST_COMMIT_RESPONSE");
   expect((await s.query(`SELECT id FROM ${quoted} WHERE id=705`)).rows).toEqual([{id:705}]);
   const retained=receipts.get(lost.token)!;expect(retained).toBeDefined();
   expect((await connect("postgres",x=>x.query('SELECT state FROM "BuildProductionRecordInsertReceipt" WHERE id=$1',[retained.id]))).rows).toEqual([{state:"dispatching"}]);
   expect(await mutateProjectDatabaseRecord(s,production,lost,insertion)).toEqual({kind:"insert",changed:false});
   console.log("DATABASE_BROWSER_POSTGRES_PRODUCTION_UNKNOWN_COMMIT_RETAINED=PASS");
   // Same original live connection can prove a lost COMMIT acknowledgement.
   // No fresh connection, re-dispatch, new schema or customer row inference.
   const recoverPage=await browseProjectDatabase(s,production,{action:"rows",table,offset:0},insertion);
   if(recoverPage.kind!=="rows"||!recoverPage.inserting)throw Error("PRODUCTION_INSERT_REFERENCE_REQUIRED");
   const recover={...add,token:recoverPage.inserting.token,values:[{column:"id",value:"706"},{column:"name",value:"recovered-commit"}]};
   const recoveredOutcomes:string[]=[];
   // Match the production authority: a receipt belongs to one dispatch,
   // not to every request that presents the same previously consumed token.
   const recoveryContext=()=>{
    let claimed:ReturnType<typeof productionRecordInsertReceipt>|undefined;
    return {...insertion,recoverSameSessionOutcome:true as const,claimInsert:async(request:DatabaseRecordInsert)=>{
     if(!await insertion.claimInsert(request))return false;
     claimed=receipts.get(request.token);
     if(!claimed)throw Error("PRODUCTION_INSERT_RECEIPT_REQUIRED");
     return true;
    },onOutcome:async(value:"committed"|"rolled_back")=>{
     if(!claimed)return;
     if(value==="committed")await settleProductionRecordInsert(journal,claimed);
     else await settleRolledBackProductionRecordMutation(journal,claimed);
     recoveredOutcomes.push(value);
    }};
   };
   expect(await mutateProjectDatabaseRecord(lostSession,production,recover,recoveryContext())).toEqual({kind:"insert",changed:true});
   expect(recoveredOutcomes).toEqual(["committed"]);
   const recoveredReceipt=receipts.get(recover.token)!;expect(recoveredReceipt).toBeDefined();
   const recoveredState=()=>connect("postgres",x=>x.query('SELECT state FROM "BuildProductionRecordInsertReceipt" WHERE id=$1',[recoveredReceipt.id]));
   expect((await recoveredState()).rows).toEqual([{state:"succeeded"}]);
   expect((await s.query(`SELECT id FROM ${quoted} WHERE id=706`)).rows).toEqual([{id:706}]);
   expect(await mutateProjectDatabaseRecord(s,production,recover,recoveryContext())).toEqual({kind:"insert",changed:false});
   expect(recoveredOutcomes).toEqual(["committed"]);
   expect((await recoveredState()).rows).toEqual([{state:"succeeded"}]);
   expect((await s.query(`SELECT id FROM ${quoted} WHERE id=706`)).rows).toEqual([{id:706}]);
   // An actually unavailable status leaves the receipt unresolved, even
   // when a later ROLLBACK can be acknowledged. Never pretend it aborted.
   const missingPage=await browseProjectDatabase(s,production,{action:"rows",table,offset:0},insertion);
   if(missingPage.kind!=="rows"||!missingPage.inserting)throw Error("PRODUCTION_INSERT_REFERENCE_REQUIRED");
   const missing={...add,token:missingPage.inserting.token,values:[{column:"id",value:"707"},{column:"name",value:"unknown-status"}]};
   const missingSession:AdminSession={query:async(sql,values)=>{if(sql.includes("pg_xact_status"))throw Error("STATUS_UNAVAILABLE");return lostSession.query(sql,values);}};
   await expect(mutateProjectDatabaseRecord(missingSession,production,missing,{...insertion,recoverSameSessionOutcome:true,onOutcome:report})).rejects.toThrow("LOST_COMMIT_RESPONSE");
   expect((await connect("postgres",x=>x.query('SELECT state FROM "BuildProductionRecordInsertReceipt" WHERE id=$1',[receipts.get(missing.token)!.id]))).rows).toEqual([{state:"dispatching"}]);
   expect((await s.query(`SELECT id FROM ${quoted} WHERE id=707`)).rows).toEqual([{id:707}]);
   console.log("DATABASE_BROWSER_POSTGRES_PRODUCTION_SAME_SESSION_RECOVERY=PASS");
   console.log("DATABASE_BROWSER_POSTGRES_PRODUCTION_INSERT_REPLAY_ACCEPTANCE=PASS");
   console.log("DATABASE_BROWSER_POSTGRES_PRODUCTION_EDIT_ACCEPTANCE=PASS");
  });
  // Lose the entire original session after COMMIT/ROLLBACK. Recovery uses
  // persisted transaction evidence through a new independently opened login.
  for(const mode of ["active-commit","active-abort","detached-commit","detached-abort"] as const){
   const committed=mode.endsWith("commit"),detached=mode.startsWith("detached");
   const key=Buffer.alloc(32,committed?21:22),binding=productionAllocationRecoveryBinding("9".repeat(64),{...production,ownerId:"fixture-owner",resourceId:"fixture-resource",clusterSystemId:fence.applicationSystemId});
   const checkpoint=await connect("postgres",s=>readProductionRecoveryCheckpoint(s,fence.applicationSystemId));if(!checkpoint)throw Error("CHECKPOINT_REQUIRED");
   let proof:ProductionTransactionProof|undefined,receipt:ReturnType<typeof productionRecordInsertReceipt>|undefined;
   const ctx={key,production:true as const,authorize:async()=>true,requireDurableTransactionProof:true as const,claimInsert:async(r:DatabaseRecordInsert,p?:ProductionTransactionProof)=>{
    if(!p)throw Error("MISSING_DURABLE_PROOF");proof=p;
    receipt=productionRecordInsertReceipt({projectId:production.projectId,ownerId:"fixture-owner",key,request:r});
    return claimProductionRecordInsert(journal,receipt,{binding,proof:p,checkpoint});
   },onOutcome:async()=>{throw Error("UNAVAILABLE_PLATFORM_SETTLEMENT");}};
   const operation=async(s:AdminSession)=>{
    const page=await browseProjectDatabase(s,production,{action:"rows",table,offset:0},ctx);
    if(page.kind!=="rows"||!page.inserting)throw Error("INSERT_TOKEN_REQUIRED");
    const r:DatabaseRecordInsert={action:"insert",table,token:page.inserting.token,values:[{column:"id",value:committed?(detached?"709":"708"):"701"},{column:"name",value:"cross-session"}]};
    let disconnected=false;
    const lost:AdminSession={query:async(sql,values)=>{if(disconnected)throw Error("SESSION_LOST");const answer=await s.query(sql,values);if(sql===(committed?"COMMIT":"ROLLBACK")){disconnected=true;throw Error("SESSION_LOST");}return answer;}};
    await expect(mutateProjectDatabaseRecord(lost,production,r,ctx)).rejects.toThrow();
    if(!receipt||!proof)throw Error("MISSING_PERSISTED_PROOF");
    expect((await connect("postgres",x=>x.query('SELECT state,"transactionProof" FROM "BuildProductionRecordInsertReceipt" WHERE id=$1',[receipt!.id]))).rows).toEqual([{state:"dispatching",transactionProof:JSON.stringify({proof,checkpoint})}]);
    // A second connection cannot settle while the original backend is live.
    await sessionAs(production.database,production.runtimeRole,production.runtimePassword,async other=>{
     expect(await observeCrossSessionProductionTransaction(other,production,proof!)).toBeNull();
     expect(await connect(production.database,a=>observeDetachedProductionTransaction(a,{database:production.database,clusterSystemId:fence.applicationSystemId},proof!,checkpoint))).toBeNull();
    });
   };
   await sessionAs(production.database,production.runtimeRole,production.runtimePassword,operation);
   if(!receipt||!proof)throw Error("MISSING_PROOF");
   if(detached){
    // Actual suspended runtime (NOLOGIN and no CONNECT); admin can observe
    // only the exact terminal transaction proof without using that role.
    const fenceBinding="b".repeat(64),identity={database:production.database,clusterSystemId:fence.applicationSystemId};
    // Wait for the actual backend exit before the canonical drain assertion.
    let gone=false;for(let attempt=0;attempt<30&&!gone;attempt++){const active=await connect(production.database,a=>a.query("SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_stat_activity WHERE pid=$1) AS active",[proof!.pid]));gone=active.rows[0]?.active===false;if(!gone)await new Promise(resolve=>setTimeout(resolve,20));}
    expect(gone).toBe(true);
    await suspendProductionRuntime(connect,fence,production,fenceBinding,async()=>true);
    expect((await observeProductionRuntimeFence(connect,fence,production)).state).toBe("suspended");
    const recovery={projectId:production.projectId,ownerId:"fixture-owner",binding,authorize:async()=>true,observe:async(p:ProductionTransactionProof,c:string)=>{const outcome=await connect(production.database,a=>observeDetachedProductionTransaction(a,identity,p,c));return outcome&&await connect("postgres",a=>readProductionRecoveryCheckpoint(a,identity.clusterSystemId))===c?outcome:null;}};
    expect(await connect(production.database,a=>observeDetachedProductionTransaction(a,{...identity,clusterSystemId:"1"},proof!,checkpoint))).toBeNull();
    expect(await connect(production.database,a=>observeDetachedProductionTransaction(a,identity,proof!,"1:0/0:"+proof!.postmaster))).toBeNull();
    expect(await recoverPendingProductionRecordMutation(journal,{...recovery,binding:"f".repeat(64)})).toBe(false);
    let recovered=false;for(let attempt=0;attempt<30&&!recovered;attempt++){recovered=await recoverPendingProductionRecordMutation(journal,recovery);if(!recovered)await new Promise(resolve=>setTimeout(resolve,20));}
    expect(recovered).toBe(true);expect(await recoverPendingProductionRecordMutation(journal,recovery)).toBe(false);
    expect((await connect("postgres",x=>x.query('SELECT state FROM "BuildProductionRecordInsertReceipt" WHERE id=$1',[receipt!.id]))).rows).toEqual([{state:committed?"succeeded":"rolled_back"}]);
    expect((await connect(production.database,x=>x.query(`SELECT id FROM ${quoted} WHERE id=709`))).rows).toEqual([{id:709}]);
    expect((await observeProductionRuntimeFence(connect,fence,production)).state).toBe("suspended");
    await reopenProductionRuntime(connect,fence,production,fenceBinding,async()=>true,verifyHistory);
    continue;
   }
   // Wait only for the actual backend exit; never infer outcome from elapsed time.
   await sessionAs(production.database,production.runtimeRole,production.runtimePassword,async other=>{
    const recovery={projectId:production.projectId,ownerId:"fixture-owner",binding,authorize:async()=>true,observe:async(p:ProductionTransactionProof,expectedCheckpoint:string)=>{const result=await observeCrossSessionProductionTransaction(other,production,p);return result&&await connect("postgres",s=>readProductionRecoveryCheckpoint(s,fence.applicationSystemId))===expectedCheckpoint?result:null;}};
    expect(await observeCrossSessionProductionTransaction(other,production,{...proof!,postmaster:"1"})).toBeNull();
    expect(await recoverPendingProductionRecordMutation(journal,{...recovery,binding:"f".repeat(64)})).toBe(false);
    let recovered=false;
    for(let attempt=0;attempt<30&&!recovered;attempt++){recovered=await recoverPendingProductionRecordMutation(journal,recovery);if(!recovered)await new Promise(resolve=>setTimeout(resolve,20));}
    expect(recovered).toBe(true);expect(await recoverPendingProductionRecordMutation(journal,recovery)).toBe(false);
    expect((await connect("postgres",x=>x.query('SELECT state FROM "BuildProductionRecordInsertReceipt" WHERE id=$1',[receipt!.id]))).rows).toEqual([{state:committed?"succeeded":"rolled_back"}]);
    expect((await other.query(`SELECT id FROM ${quoted} WHERE id=708`)).rows).toEqual([{id:708}]);
   });
  }
  console.log("DATABASE_BROWSER_POSTGRES_PRODUCTION_CROSS_SESSION_RECOVERY=PASS");
  console.log("DATABASE_BROWSER_POSTGRES_PRODUCTION_DETACHED_RECOVERY=PASS");
  // The chat card retains only the read request; a freshly authorized browser
  // query reads the current production allocation using its existing engine.
  const queryCardText=makeZoeProductionQueryCard(production.projectId,{table,environment:"production",limit:2,query:{filter:{column:"id",operator:"gte",value:"708"},sort:{column:"id",direction:"asc"}}});
  const queryCard=readZoeProductionQueryCard("assistant",queryCardText,production.projectId);
  if(!queryCard)throw Error("PRODUCTION_QUERY_CARD_REQUIRED");
  expect(queryCardText).not.toContain("cross-session");
  const queryEnvelope=parseProductionDatabaseBrowserRequest({environment:"production",request:{action:"rows",table:queryCard.command.table,offset:0,query:queryCard.command.query}});
  if(queryEnvelope?.request.action!=="rows")throw Error("PRODUCTION_QUERY_REQUEST_REQUIRED");
  const queryRequest=queryEnvelope.request;
  await sessionAs(production.database,production.runtimeRole,production.runtimePassword,async s=>{
   const page=await browseProjectDatabase(s,production,queryRequest);
   if(page.kind!=="rows")throw Error("PRODUCTION_QUERY_PAGE_REQUIRED");
   expect(page.rows.slice(0,2)).toEqual([["708","cross-session"],["709","cross-session"]]);
   expect(page.editing).toBeUndefined();expect(page.inserting).toBeUndefined();expect(page.target).toBeUndefined();
   const text=formatZoeDatabaseRecordQuery(queryCard.command,page);
   expect(text).toContain("Production database query result (read-only).");
   expect(text).toContain('"708","cross-session"');
   expect(text).toContain('"709","cross-session"');
   expect(text).toContain("Showing 2 record(s)");
  });
  console.log("DATABASE_BROWSER_POSTGRES_PRODUCTION_QUERY_CARD_ACCEPTANCE=PASS");
  await sessionAs(plan.database,plan.runtimeRole,plan.runtimePassword,async s=>{
   await expect(browseProjectDatabase(s,production,{action:"rows",table,offset:0})).rejects.toThrow();
   const page=await browseProjectDatabase(s,plan,{action:"rows",table,offset:0,query:{filter:{column:"id",operator:"gt",value:"700"}}});if(page.kind!=="rows")throw Error("DEVELOPMENT_PAGE_REQUIRED");expect(page.rows).toEqual([]);
  });
  expect((await observeProductionRuntimeFence(connect,fence,production)).state).toBe("open");
  console.log("DATABASE_BROWSER_POSTGRES_PRODUCTION_ISOLATION_ACCEPTANCE=PASS");
  console.log("DATABASE_BROWSER_POSTGRES_ACCEPTANCE=PASS NO_EXISTING_DATABASE_ACCESS=YES");
 }finally{
  if(existsSync(join(data,"postmaster.pid")))run("pg_ctl",["-D",data,"-m","fast","-w","stop"]);
  rmSync(root,{recursive:true,force:true});
 }
},120_000);
