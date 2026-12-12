import {randomUUID,randomBytes,createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {expect,it,vi} from "vitest";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {aiCreditResultKeyring} from "./aiCreditResultCrypto";
import {createPrismaZoeAgentCheckpointStore,readOwnedZoeAgentCheckpoint,listOwnedZoeAgentCheckpoints} from "./zoeAgentCheckpointStore";
import {claimZoeAgentExecution,stopZoeAgentExecution} from "./zoeAgentExecution";
import {agentCommitChatTurnId,agentCommitEditsDigest,readOwnedAgentCommitOutcome,type ZoeAgentCommitScope} from "./zoeAgentCommitOutcome";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
vi.mock("server-only",()=>({}));
const hash=(text:string)=>createHash("sha256").update(text).digest("hex");
const enabled=process.env.ZOEBUILD_AGENT_COMMIT_ACCEPTANCE==="LOCAL_55432_LEARNOIR";
it.runIf(enabled)("commits an operation outcome atomically with inline and managed source, rejects stale checkpoints and duplicate commits",async()=>{
  const url=new URL(process.env.DATABASE_URL??"");
  if(process.platform!=="darwin"||!["postgresql:","postgres:"].includes(url.protocol)||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||url.port!=="55432"||url.pathname!=="/learnoir_db"||(url.searchParams.get("schema")??"public")!=="public"||url.searchParams.has("options"))throw Error("LOCAL_DATABASE_REFUSED");
  const {getPrismaClient}=await import("@zoeskoul/db");const db=getPrismaClient();
  const {createPrismaBuildProjectSourceWriter}=await import("./saveBuildProjectSource");
  const {createPrismaManagedBinaryPort}=await import("./prismaManagedBinaryPort");
  const ownerId=`commit-${randomUUID()}`;let created=false;
  const keyring=aiCreditResultKeyring({v1:randomBytes(32).toString("base64")});
  const ws=(content:string):WorkspaceStateV2=>({version:2,language:"web",stdin:"",expanded:[],leftPct:30,openTabs:["page"],entryFileId:"page",activeFileId:"page",nodes:[{id:"page",kind:"file",name:"index.html",parentId:null,content,createdAt:1,updatedAt:1}]} as WorkspaceStateV2);
  const before="<!doctype html><html><body>Before</body></html>",after="<!doctype html><html><body>After</body></html>";
  try{
    const [identity]=await db.$queryRaw<Array<{ok:boolean}>>`SELECT current_database()='learnoir_db' AND current_schema()='public' AND inet_server_port()=55432 AND host(inet_server_addr()) IN ('127.0.0.1','::1') AND NOT pg_is_in_recovery() AS ok`;
    if(!identity?.ok)throw Error("DATABASE_IDENTITY_REFUSED");
    // Exercise the backfill against a session-private shadow of the table.
    // The real live checkpoint table and all saved revisions are untouched.
    const migration=readFileSync(new URL("../../../../../packages/db/prisma/migrations/20261203020000_zoebuild_compact_committed_agent_checkpoints/migration.sql",import.meta.url),"utf8");
    const update=migration.match(/^UPDATE [\s\S]+?;/m)?.[0];
    expect(update).toBeDefined();
    await db.$transaction(async tx=>{
      await tx.$executeRaw`CREATE TEMP TABLE "ZoeBuildAgentCheckpoint" (
        id int, phase text, "stagedFileCount" int, "keyId" text, nonce text, tag text,
        ciphertext text, "sourceVersion" int, "commitOutcome" jsonb
      ) ON COMMIT DROP`;
      await tx.$executeRaw`INSERT INTO pg_temp."ZoeBuildAgentCheckpoint" VALUES
        (1,'proposal-ready',1,'v1','nonce','tag','completed',1,
          jsonb_build_object('format',1,'sourceVersion',2,'editsSha256',repeat('a',64),'nativeMediaApplied',false)),
        (2,'verification-pending',1,'v1','nonce','tag','unfinished',1,NULL),
        (3,'proposal-ready',1,'v1','nonce','tag','inconsistent receipt',1,
          jsonb_build_object('format',1,'sourceVersion',3,'editsSha256',repeat('a',64),'nativeMediaApplied',false))`;
      expect(await tx.$executeRawUnsafe(update!)).toBe(1);
      expect(await tx.$executeRawUnsafe(update!)).toBe(0);
      const rows=await tx.$queryRaw<Array<{ciphertext:string}>>`SELECT ciphertext FROM pg_temp."ZoeBuildAgentCheckpoint" ORDER BY id`;
      expect(rows.map(row=>row.ciphertext)).toEqual(["","unfinished","inconsistent receipt"]);
    });
    await db.user.create({data:{id:ownerId}});created=true;
    vi.stubEnv("ZOEBUILD_MANAGED_R2_WRITES","0");
    for(const managed of [false,true])for(const fenced of [false,true]){
      const buildProjectId=`commit-${randomUUID()}`,codeProjectId=`code-${randomUUID()}`,operationId=`zb:edit:${buildProjectId}:${randomUUID()}`;
      await db.$transaction(async tx=>{
        await tx.codeProject.create({data:{id:codeProjectId,ownerId,title:"Synthetic commit acceptance",language:"web",workspace:JSON.parse(JSON.stringify(ws(before))),entryPath:"index.html",activePath:"index.html",currentVersion:1}});
        await tx.buildProject.create({data:{id:buildProjectId,codeProjectId,stackId:"tanstack-start-v1"}});
        await tx.codeProjectRevision.create({data:{projectId:codeProjectId,version:1,snapshot:JSON.parse(JSON.stringify(ws(before))),createdById:ownerId}});
      });
      const scope={client:db,userId:ownerId,buildProjectId,operationId,keyring};
      const store=createPrismaZoeAgentCheckpointStore({...scope,sourceVersion:1,userRequest:"Synthetic commit",conversation:[],requestedPage:null});
      const edits=[{path:"index.html",content:after,create:false,beforeSha256:hash(before)}];
      const initial:ZoeAgentCheckpointState={phase:"working",nextStep:0,stagedEdits:[],fullyReadPaths:[],inspected:[],observations:[],responseCorrections:0};
      const pending:ZoeAgentCheckpointState={...initial,phase:"verification-pending",nextStep:1,stagedEdits:edits,proposalSummary:"Synthetic commit"};
      await store.preserve(initial);await store.preserve(pending);await store.preserve({...pending,phase:"proposal-ready"},pending);
      const checkpoint=await readOwnedZoeAgentCheckpoint(scope);expect(checkpoint).not.toBeNull();
      let commit:ZoeAgentCommitScope={ownerId,buildProjectId,operationId,baseVersion:1,editsSha256:agentCommitEditsDigest(edits)!,checkpointContentSha256:checkpoint!.contentSha256,nativeMediaApplied:false};
      const read=()=>readOwnedAgentCommitOutcome({client:db,ownerId,buildProjectId,operationId});
      const write=(agentCommit:ZoeAgentCommitScope)=>managed?createPrismaManagedBinaryPort(db,{agentCommit}).commitOwnedRevision({scope:{ownerId,buildProjectId},expectedBaseVersion:1,sourceVersion:2,snapshot:{format:"zoebuild-r2-binary-snapshot-v1",sourceVersion:2,workspace:ws(after)},revision:{ownerId,buildProjectId,sourceVersion:2,bindings:[]}}):createPrismaBuildProjectSourceWriter(db,{agentCommit}).saveOwnedBuildProjectSource({ownerId,buildProjectId,baseVersion:1,workspace:ws(after)});
      if(fenced){
        const executionScope={client:db,userId:ownerId,buildProjectId,operationId,sourceVersion:1,executionId:randomUUID()};
        const stopped=await claimZoeAgentExecution(executionScope);
        expect(await stopZoeAgentExecution(executionScope)).toBe("stopping");
        await expect(write({...commit,executionId:executionScope.executionId})).rejects.toThrow("AGENT_EXECUTION_STOPPED");
        expect((await db.codeProject.findUniqueOrThrow({where:{id:codeProjectId}})).currentVersion).toBe(1);
        expect(await read()).toBeNull();expect(await readOwnedZoeAgentCheckpoint(scope)).not.toBeNull();
        expect(await db.zoeBuildChatMessage.count({where:{buildProjectId}})).toBe(0);
        if(managed)expect(await db.buildManagedBinaryRevision.count({where:{buildProjectId}})).toBe(0);
        await stopped.finish(false,true);
        expect((await db.buildRun.findUniqueOrThrow({where:{id:executionScope.executionId}})).status).toBe("canceled");
        await expect(write({...commit,executionId:randomUUID()})).rejects.toThrow("AGENT_EXECUTION_SCOPE_CHANGED");
        const wrongScope={...executionScope,operationId:`zb:edit:${buildProjectId}:${randomUUID()}`,executionId:randomUUID()};
        const wrong=await claimZoeAgentExecution(wrongScope);
        await expect(write({...commit,executionId:wrongScope.executionId})).rejects.toThrow("AGENT_EXECUTION_SCOPE_CHANGED");
        await wrong.finish(false);
        const current={...executionScope,executionId:randomUUID()};
        await claimZoeAgentExecution(current);
        commit={...commit,executionId:current.executionId};
      }
      await expect(write({...commit,checkpointContentSha256:"0".repeat(64)})).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
      expect((await db.codeProject.findUniqueOrThrow({where:{id:codeProjectId}})).currentVersion).toBe(1);
      expect(await db.codeProjectRevision.count({where:{projectId:codeProjectId}})).toBe(1);expect(await read()).toBeNull();
      if(managed)expect(await db.buildManagedBinaryRevision.count({where:{buildProjectId}})).toBe(0);
      const clientTurnId=agentCommitChatTurnId(commit);
      expect(await db.zoeBuildChatMessage.count({where:{buildProjectId}})).toBe(0);
      // A real unique-key collision must roll back the entire source transaction.
      await db.zoeBuildChatMessage.create({data:{buildProjectId,clientTurnId,savedVersion:1,role:"assistant",text:"Synthetic conflicting turn"}});
      await expect(write(commit)).rejects.toThrow();
      expect((await db.codeProject.findUniqueOrThrow({where:{id:codeProjectId}})).currentVersion).toBe(1);
      expect(await db.codeProjectRevision.count({where:{projectId:codeProjectId}})).toBe(1);
      expect(await read()).toBeNull();
      expect(await readOwnedZoeAgentCheckpoint(scope)).not.toBeNull();
      if(managed)expect(await db.buildManagedBinaryRevision.count({where:{buildProjectId}})).toBe(0);
      if(commit.executionId)expect((await db.buildRun.findUniqueOrThrow({where:{id:commit.executionId}})).status).toBe("running");
      await db.zoeBuildChatMessage.delete({where:{buildProjectId_clientTurnId:{buildProjectId,clientTurnId}}});
      const results=await Promise.allSettled([write(commit),write(commit)]);
      expect(results.some(r=>r.status==="fulfilled")).toBe(true);
      expect((await db.codeProject.findUniqueOrThrow({where:{id:codeProjectId}})).currentVersion).toBe(2);
      expect(await db.codeProjectRevision.count({where:{projectId:codeProjectId}})).toBe(2);
      expect(await read()).toMatchObject({baseVersion:1,currentSourceVersion:2,outcome:{sourceVersion:2,editsSha256:commit.editsSha256,nativeMediaApplied:false,chatReceiptStored:true}});
      const chat=await db.zoeBuildChatMessage.findMany({where:{buildProjectId},select:{clientTurnId:true,savedVersion:true,role:true,text:true}});
      expect(chat).toEqual([{clientTurnId,savedVersion:2,role:"assistant",text:"Verified changes saved as version 2. Live preview updates separately. This does not publish the site."}]);
      expect(await readOwnedAgentCommitOutcome({client:db,ownerId:"foreign-owner",buildProjectId,operationId})).toBeNull();
      expect(await listOwnedZoeAgentCheckpoints(scope)).toEqual([]);
      expect(await readOwnedZoeAgentCheckpoint(scope)).toBeNull();
      const [receipt]=await db.$queryRaw<Array<{ciphertext:string;stagedFileCount:number;retainedPayloadBytes:bigint}>>`
        SELECT ciphertext,"stagedFileCount","retainedPayloadBytes" FROM "ZoeBuildAgentCheckpoint"
        WHERE "buildProjectId"=${buildProjectId} AND "userId"=${ownerId} AND "operationId"=${operationId}`;
      expect(receipt).toEqual({ciphertext:"",stagedFileCount:0,retainedPayloadBytes:0n});
      if(managed)expect(await db.buildManagedBinaryRevision.count({where:{buildProjectId}})).toBe(1);
      if(commit.executionId){
        const completed=await db.buildRun.findUniqueOrThrow({where:{id:commit.executionId}});
        expect(completed.status).toBe("succeeded");expect(completed.completedAt).not.toBeNull();expect(completed.errorCode).toBeNull();
        expect(await stopZoeAgentExecution({client:db,userId:ownerId,buildProjectId,executionId:commit.executionId})).toBe("finished");
        expect((await db.buildRun.findUniqueOrThrow({where:{id:commit.executionId}})).status).toBe("succeeded");
        console.log(`AGENT_COMMIT_EXECUTION_FENCE_${managed?"MANAGED":"INLINE"}_PG=PASS STOP_BEFORE_SAVE=PASS STOP_AFTER_SAVE=PASS WRONG_EXECUTION=PASS EXECUTION_ROLLBACK=PASS`);
      }
      console.log(`AGENT_COMMIT_ATOMIC_${managed?"MANAGED":"INLINE"}_PG=PASS ROLLBACK=PASS CONCURRENT_DUPLICATE=PASS OWNER_SCOPE=PASS PAYLOAD_COMPACTED=PASS CHAT_RECEIPT_ATOMIC=PASS`);
    }
  }finally{
    vi.unstubAllEnvs();
    try{if(created)await db.user.delete({where:{id:ownerId}});}finally{await db.$disconnect();}
  }
},60000);
