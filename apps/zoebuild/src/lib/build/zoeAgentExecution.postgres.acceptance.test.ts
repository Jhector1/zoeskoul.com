import { randomUUID } from "node:crypto";
import { expect,it } from "vitest";
import { claimZoeAgentExecution,stopZoeAgentExecution,readZoeAgentExecutionState } from "./zoeAgentExecution";

it.runIf(process.env.ZOEBUILD_AGENT_EXECUTION_ACCEPTANCE==="LOCAL_ONLY")("serializes concurrent owner-scoped agent runs and exact Stop on local PostgreSQL",async()=>{
  const url=new URL(process.env.DATABASE_URL??"");
  const fixture=process.env.ZOEAI_BUILD_FIXTURE;
  if(fixture&&!/^\/private\/tmp\/zoe-working-[a-zA-Z0-9]{8}$/.test(fixture))throw Error("LOCAL_DATABASE_REFUSED");
  const port=fixture?55438:55432;
  if(process.platform!=="darwin"||!["postgres:","postgresql:"].includes(url.protocol)||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||url.port!==String(port)||url.pathname!=="/learnoir_db"||(url.searchParams.get("schema")??"public")!=="public"||url.searchParams.has("options"))throw Error("LOCAL_DATABASE_REFUSED");
  const {getPrismaClient}=await import("@zoeskoul/db");const db=getPrismaClient();
  const userId="cmt4l07dg000cgqdlou8oshpk",buildProjectId="cmx5gxu68000l84dlzui4kr4a";
  const ids=[randomUUID(),randomUUID(),randomUUID(),randomUUID()];let authorized=false;
  try{
    const identity=await db.$queryRaw<Array<{ok:boolean}>>`SELECT current_database()='learnoir_db' AND current_schema()='public' AND inet_server_port()=${port} AND host(inet_server_addr()) IN ('127.0.0.1','::1') AND NOT pg_is_in_recovery() AS ok`;
    if(fixture){
      const [target]=await db.$queryRaw<Array<{dir:string;dbrole:string}>>`SELECT current_setting('data_directory') AS dir,current_user::text AS dbrole`;
      if(target?.dir!==fixture+"/data"||target.dbrole!=="zoeai_fixture")throw Error("DATABASE_IDENTITY_REFUSED");
    }
    if(!identity[0]?.ok)throw Error("DATABASE_IDENTITY_REFUSED");
    const owner=await db.buildProject.findFirst({where:{id:buildProjectId,status:{not:"archived"},codeProject:{ownerId:userId,archivedAt:null}},select:{codeProject:{select:{id:true,currentVersion:true}}}});
    if(!owner)throw Error("PROJECT_IDENTITY_REFUSED");authorized=true;
    const scope={client:db,userId,buildProjectId};const sourceVersion=owner.codeProject.currentVersion;
    expect(await readZoeAgentExecutionState(scope)).toBe("idle");
    const args=(executionId:string)=>({...scope,executionId,sourceVersion,operationId:`zb:edit:${buildProjectId}:${executionId}`});
    const attempts=await Promise.allSettled([claimZoeAgentExecution(args(ids[0]!)),claimZoeAgentExecution(args(ids[1]!))]);
    const winners=attempts.flatMap((result,index)=>result.status==="fulfilled"?[{run:result.value,id:ids[index]!}]:[]);
    expect(winners).toHaveLength(1);const winner=winners[0]!;
    expect(attempts.find(x=>x.status==="rejected")).toMatchObject({reason:{code:"AGENT_EXECUTION_ACTIVE"}});
    await expect(stopZoeAgentExecution({...scope,userId:"not-the-owner",executionId:winner.id})).rejects.toMatchObject({code:"AGENT_EXECUTION_SCOPE_CHANGED"});
    expect(await readZoeAgentExecutionState(scope)).toBe("running");
    await winner.run.check();
    expect(await stopZoeAgentExecution({...scope,executionId:winner.id})).toBe("stopping");
    expect(await readZoeAgentExecutionState(scope)).toBe("stopping");
    await expect(winner.run.check()).rejects.toMatchObject({code:"AGENT_EXECUTION_STOPPED"});
    await expect(claimZoeAgentExecution(args(ids[2]!))).rejects.toMatchObject({code:"AGENT_EXECUTION_ACTIVE"});
    await winner.run.finish(true);expect(await readZoeAgentExecutionState(scope)).toBe("idle");
    const next=await claimZoeAgentExecution(args(ids[2]!));
    expect(await stopZoeAgentExecution({...scope,executionId:winner.id})).toBe("stopped");await next.check();await next.finish(true);
    expect(await stopZoeAgentExecution({...scope,executionId:ids[3]!})).toBe("stopped");
    await expect(claimZoeAgentExecution(args(ids[3]!))).rejects.toMatchObject({code:"AGENT_EXECUTION_STOPPED"});
    expect(await readZoeAgentExecutionState(scope)).toBe("idle");
    expect((await db.codeProject.findUnique({where:{id:owner.codeProject.id},select:{currentVersion:true}}))?.currentVersion).toBe(sourceVersion);
    console.log("AGENT_EXECUTION_POSTGRES=PASS CONCURRENT_ADMISSION=PASS OWNER_STOP=PASS PRE_ADMISSION_STOP=PASS SOURCE_UNCHANGED=YES");
  }finally{try{if(authorized)await db.buildRun.deleteMany({where:{id:{in:ids},buildProjectId,operation:"ai_edit",meta:{path:["kind"],equals:"zoe-agent-execution-v1"}}});}finally{await db.$disconnect();}}
},30000);
