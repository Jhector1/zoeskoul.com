import {randomUUID,randomBytes} from "node:crypto";
import {expect,it} from "vitest";
import {aiCreditResultKeyring} from "./aiCreditResultCrypto";
import {createPrismaZoeAgentCheckpointStore,readOwnedZoeAgentCheckpoint} from "./zoeAgentCheckpointStore";
import type {ZoeAgentCheckpointState,ZoeStandaloneDependencyPreparation} from "./zoeAgentCheckpointState";
import {candidateCommitRequestDigest} from "./zoeVerifiedCandidateEvidence";
import {isBuilderV1LocalTestDatabase} from "@zoeskoul/platform-server/billing/platformBuilderFreePolicy";
const enabled=process.env.ZOEBUILD_STANDALONE_CHECKPOINT_ACCEPTANCE==="LOCAL_ONLY";
it.runIf(enabled)("GEN9FE durable signed dependency state uses exact same-ordinal PostgreSQL CAS",async()=>{
  if(process.platform!=="darwin"||!isBuilderV1LocalTestDatabase(process.env))throw Error("LOCAL_DATABASE_REFUSED");
  const {getPrismaClient}=await import("@zoeskoul/db");const db=getPrismaClient();
  let cleanup:{projectId:string;ownerId:string;operationId:string}|undefined;
  try{
    const identity=await db.$queryRaw<Array<{ok:boolean}>>`SELECT current_database()='learnoir_db' AND current_schema()='public' AND inet_server_port()=55432 AND host(inet_server_addr()) IN ('127.0.0.1','::1') AND NOT pg_is_in_recovery() AS ok`;
    if(identity.length!==1||identity[0]?.ok!==true)throw Error("DATABASE_IDENTITY_REFUSED");
    const projects=await db.buildProject.findMany({where:{stackId:"tanstack-start-v1",status:"draft",codeProject:{title:"GEN9 Database Acceptance",visibility:"private",scopeKind:"personal",archivedAt:null}},select:{id:true,codeProject:{select:{id:true,ownerId:true,currentVersion:true}}}});
    if(projects.length!==1||!projects[0]?.codeProject.ownerId)throw Error("EXACT_LOCAL_FIXTURE_REQUIRED");
    const project=projects[0]!,userId=project.codeProject.ownerId,buildProjectId=project.id,sourceVersion=project.codeProject.currentVersion;
    const operationId=`zb:edit:${buildProjectId}:${randomUUID()}`;
    cleanup={projectId:buildProjectId,ownerId:userId,operationId};
    const keyring=aiCreditResultKeyring({v1:randomBytes(32).toString("base64")});
    const args={client:db,userId,buildProjectId,sourceVersion,operationId,userRequest:"Synthetic GEN9FE checkpoint acceptance",conversation:[],requestedPage:null,keyring,funding:"paid" as const};
    const store=createPrismaZoeAgentCheckpointStore(args);
    const edits=[{path:"package.json",content:"synthetic private manifest",create:false}];
    const digest=candidateCommitRequestDigest(edits);
    const state:ZoeAgentCheckpointState={sourceScope:"standalone-draft",phase:"working",nextStep:2,stagedEdits:edits,fullyReadPaths:["package.json"],inspected:[],responseCorrections:0,
      observations:[{action:"standalone-draft-prepared",arguments:{draftSha256:digest},response:{state:"unverified-draft",summary:"Synthetic",stagedFileCount:1}}]};
    const preparation:ZoeStandaloneDependencyPreparation={format:1,sourceSha256:"a".repeat(64),specificationSha256:"b".repeat(64),draftSha256:digest,snapshotSha256:"c".repeat(64),dependencyMode:"resolved",lockfile:"synthetic private lock bytes",approval:"synthetic seal"};
    await store.preserve(state);const retained=await store.retainStandaloneDependencies(state,preparation);
    expect(await store.retainStandaloneDependencies(state,preparation)).toBe(retained);
    const restored=await readOwnedZoeAgentCheckpoint({...args});
    expect(restored).toMatchObject({sourceVersion,contentSha256:retained,draft:{state:{...state,standaloneDependencyPreparation:preparation}}});
    await expect(store.retainStandaloneDependencies(state,{...preparation,lockfile:"different lock"})).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    await expect(store.preserve({...state,nextStep:3})).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    await expect(store.preserve({...state,standaloneDependencyPreparation:preparation})).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    expect(await readOwnedZoeAgentCheckpoint({...args,userId:"not-the-owner"})).toBeNull();
    const rows=await db.$queryRaw<Array<{ciphertext:string;nextStep:number}>>`SELECT ciphertext,"nextStep" FROM "ZoeBuildAgentCheckpoint" WHERE "buildProjectId"=${buildProjectId} AND "userId"=${userId} AND "operationId"=${operationId}`;
    expect(rows).toHaveLength(1);expect(rows[0]?.nextStep).toBe(2);expect(rows[0]?.ciphertext).not.toContain("synthetic private lock bytes");
    const after=await db.codeProject.findUnique({where:{id:project.codeProject.id},select:{currentVersion:true}});expect(after?.currentVersion).toBe(sourceVersion);
    console.log("GEN9FE_DURABLE_PREPARED_CHECKPOINT_PG=PASS SAME_ORDINAL=YES SOURCE_UNCHANGED=YES");
  }finally{
    try{
      if(cleanup){await db.$executeRaw`DELETE FROM "ZoeBuildAgentCheckpoint" WHERE "buildProjectId"=${cleanup.projectId} AND "userId"=${cleanup.ownerId} AND "operationId"=${cleanup.operationId}`;
        const rows=await db.$queryRaw<Array<{count:bigint}>>`SELECT count(*) AS count FROM "ZoeBuildAgentCheckpoint" WHERE "buildProjectId"=${cleanup.projectId} AND "userId"=${cleanup.ownerId} AND "operationId"=${cleanup.operationId}`;expect(rows[0]?.count).toBe(0n);console.log("GEN9FE_SYNTHETIC_CHECKPOINT_CLEANUP=PASS");}
    }finally{await db.$disconnect();}
  }
},30000);
