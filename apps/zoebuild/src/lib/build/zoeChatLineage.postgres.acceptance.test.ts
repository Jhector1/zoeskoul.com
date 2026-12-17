import {randomUUID} from "node:crypto";
import {expect,it} from "vitest";
import {readZoeChatAncestors,ZOE_CHAT_REVISION_SCAN_LIMIT} from "./zoeChatRevisionAncestry";

it.runIf(process.env.ZOEBUILD_CHAT_LINEAGE_ACCEPTANCE==="LOCAL_ONLY")("retains exact chat lineage independent of snapshot retention and internal restores",async()=>{
  const url=new URL(process.env.DATABASE_URL??"");
  if(process.platform!=="darwin"||!["postgresql:","postgres:"].includes(url.protocol)||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||url.port!=="55432"||url.pathname!=="/learnoir_db"||(url.searchParams.get("schema")??"public")!=="public"||url.searchParams.has("options"))throw Error("LOCAL_DATABASE_REFUSED");
  const {getPrismaClient}=await import("@zoeskoul/db");const db=getPrismaClient();
  const ownerId=`lineage-${randomUUID()}`,codeProjectId=`code-${randomUUID()}`,buildProjectId=`build-${randomUUID()}`,plainId=`plain-${randomUUID()}`;
  let created=false;
  const workspace={version:2,language:"web",nodes:[]};
  try{
    const [identity]=await db.$queryRaw<Array<{ok:boolean}>>`SELECT current_database()='learnoir_db' AND current_schema()='public' AND inet_server_port()=55432 AND host(inet_server_addr()) IN ('127.0.0.1','::1') AND NOT pg_is_in_recovery() AS ok`;
    if(!identity?.ok)throw Error("DATABASE_IDENTITY_REFUSED");
    await db.user.create({data:{id:ownerId}});created=true;
    await db.codeProject.create({data:{id:codeProjectId,ownerId,title:"Synthetic lineage acceptance",language:"web",workspace,currentVersion:1}});
    await db.codeProjectRevision.create({data:{projectId:codeProjectId,version:1,snapshot:workspace,meta:{unrelated:"not copied"},createdById:ownerId}});
    await db.buildProject.create({data:{id:buildProjectId,codeProjectId,stackId:"tanstack-start-v1"}});
    const read=(selected:number)=>readZoeChatAncestors(selected,at=>db.zoeBuildChatLineage.findMany({where:{buildProjectId,version:{lte:at}},orderBy:{version:"desc"},take:ZOE_CHAT_REVISION_SCAN_LIMIT,select:{version:true,meta:true,note:true,createdAt:true}}));
    const parentVersions=async (selected:number)=>(await read(selected)).map(row=>row.savedVersion);
    expect((await db.zoeBuildChatLineage.findUniqueOrThrow({where:{buildProjectId_version:{buildProjectId,version:1}}})).meta).toEqual({});
    // Advance without a snapshot, exactly the gap observed in Lumina.
    // Force two non-UTC session timezones on the very connection that writes
    // the head. Compare in PostgreSQL against the actual UTC clock so a
    // client-side Date decoder cannot mask a timezone error.
    for(const [version,zone] of [[2,"America/Chicago"],[3,"Asia/Tokyo"]] as const){
      await db.$transaction(async tx=>{
        const [configured]=await tx.$queryRaw<Array<{zone:string}>>`SELECT set_config('TimeZone',${zone},true) AS zone`;
        expect(configured?.zone).toBe(zone);
        await tx.codeProject.update({where:{id:codeProjectId},data:{currentVersion:version}});
        const [clock]=await tx.$queryRaw<Array<{ok:boolean}>>`SELECT abs(extract(epoch FROM ("createdAt" - (clock_timestamp() AT TIME ZONE 'UTC')))) < 10 AS ok FROM "ZoeBuildChatLineage" WHERE "buildProjectId"=${buildProjectId} AND version=${version}`;
        expect(clock?.ok).toBe(true);
      });
    }
    await db.codeProjectRevision.create({data:{projectId:codeProjectId,version:3,snapshot:workspace,meta:{baseVersion:2,unrelated:"not copied"},createdById:ownerId}});
    expect(await parentVersions(3)).toEqual([2,1]);
    // A new branch starts from the exact selected ancestor, not the latest source token.
    await db.codeProject.update({where:{id:codeProjectId},data:{currentVersion:4,meta:{lastMutation:"history-restore",restoredSnapshotVersion:4,restoredFromVersion:1,activeHistoryVersion:1,activeHistorySourceVersion:4}}});
    await db.codeProject.update({where:{id:codeProjectId},data:{currentVersion:5}});
    await db.codeProject.update({where:{id:codeProjectId},data:{currentVersion:6,meta:{activeHistoryVersion:5,activeHistorySourceVersion:6}}});
    await db.codeProject.update({where:{id:codeProjectId},data:{currentVersion:7}});
    expect(await parentVersions(7)).toEqual([5,1]);
    expect(await parentVersions(3)).toEqual([2,1]);
    expect((await db.zoeBuildChatLineage.findMany({where:{buildProjectId,note:{not:null}},orderBy:{version:"asc"}})).map(row=>row.version)).toEqual([4,6]);
    await db.codeProjectRevision.deleteMany({where:{projectId:codeProjectId}});
    expect(await db.codeProjectRevision.count({where:{projectId:codeProjectId}})).toBe(0);
    expect(await parentVersions(7)).toEqual([5,1]);expect(await parentVersions(3)).toEqual([2,1]);
    await expect(db.$transaction(async tx=>{
      await tx.codeProject.update({where:{id:codeProjectId},data:{currentVersion:8}});
      expect(await tx.zoeBuildChatLineage.count({where:{buildProjectId,version:8}})).toBe(1);
      throw Error("SYNTHETIC_LINEAGE_ROLLBACK");
    })).rejects.toThrow("SYNTHETIC_LINEAGE_ROLLBACK");
    expect(await db.zoeBuildChatLineage.count({where:{buildProjectId,version:8}})).toBe(0);
    expect((await db.codeProject.findUniqueOrThrow({where:{id:codeProjectId}})).currentVersion).toBe(7);
    // Generic non-builder CodeProject writes do not create ZoeBuild lineage.
    await db.codeProject.create({data:{id:plainId,ownerId,title:"Synthetic ordinary source",language:"web",workspace,currentVersion:1}});
    await db.codeProject.update({where:{id:plainId},data:{currentVersion:2}});
    expect(await db.zoeBuildChatLineage.count({where:{buildProject:{codeProjectId:plainId}}})).toBe(0);
    // Metadata rows cascade only on project deletion, never on source snapshot deletion.
    await db.buildProject.delete({where:{id:buildProjectId}});
    expect(await db.zoeBuildChatLineage.count({where:{buildProjectId}})).toBe(0);
    console.log("GEN7_CHAT_LINEAGE_PG=PASS SNAPSHOT_INDEPENDENT=PASS HEAD_WITHOUT_SNAPSHOT=PASS RESTORED_BRANCH=PASS ROLLBACK=PASS PROJECT_CASCADE=PASS UTC_SESSION_INDEPENDENCE=PASS");
  }finally{try{if(created)await db.user.delete({where:{id:ownerId}});}finally{await db.$disconnect();}}
},60000);
