import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { sealProjectDependencies } from "@zoeskoul/build-preparation";
import { pathOf } from "@zoeskoul/learner-workspace/ide/fsTree";
import { TANSTACK_START_TEMPLATE_V1 } from "../../../../../packages/build-template-registry/src/tanstackStartTemplate";
import JSZip from "jszip";
import { parseQuickImportZip } from "./quickImportZip";
import { offerWorkingPreview, workingPreviewSource, acknowledgeWorkingPreview, workingLeaseHead } from "./zoeWorkingPreview";
import { readZoeAgentExecution } from "./zoeAgentExecution";

const ports=vi.hoisted(()=>({project:vi.fn(),checkpoint:vi.fn(),db:{}}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:ports.db}));
vi.mock("./readBuildProjects",()=>({createPrismaBuildProjectReader:()=>({getOwnedBuildProject:ports.project})}));
vi.mock("./zoeAgentCheckpointStore",()=>({readOwnedZoeAgentCheckpoint:ports.checkpoint}));
vi.mock("./zoeMediaPlacementServer",()=>({prepareOwnedNativeMediaPlacement:async()=>null}));

// Opt in only on a disposable local database. All SQL operates on temporary
// tables in one transaction. Project hydration and decryption are fixture ports.
describe.runIf(process.env.ZOEBUILD_WORKING_PG==="LOCAL_ONLY")("working preview SQL",()=>{
  it("pins complete batches, coalesces repeats and revokes a lease on Stop or competing promotion",async()=>{
    const url=new URL(process.env.DATABASE_URL??"");
    if(url.hostname!=="localhost"||url.pathname!=="/zoe_working_test"||
      !/^\/private\/tmp\/zoe-working-[a-zA-Z0-9]+$/.test(url.searchParams.get("host")??""))throw Error("LOCAL_DATABASE_REFUSED");
    const {getPrismaClient}=await import("@zoeskoul/db");
    const db=getPrismaClient();
    const userId="owner_a",buildProjectId="project_a",operationId="zb:edit:project_a:test";
    const executionId="8a76ddcd-fba2-41c6-bf12-1ee86421ec77";
    const access={userId,entitlements:[]},scope={userId,buildProjectId,executionId,operationId,baseVersion:11};
    const secret=randomBytes(32).toString("hex");
    vi.stubEnv("ZOEBUILD_DEPENDENCY_APPROVAL_SECRET",secret);
    const zip=new JSZip();
    for(const f of TANSTACK_START_TEMPLATE_V1.files)zip.file(f.path,f.content);
    const workspace=(await parseQuickImportZip(await zip.generateAsync({type:"nodebuffer"}))).workspace;
    const file=(path:string)=>workspace.nodes.flatMap(n=>n.kind==="file"&&pathOf(workspace.nodes,n.id)===path?[n.content]:[])[0]!;
    const path="src/routes/index.tsx";
    const lockfile="lockfileVersion: '9.0'\n";
    const approval=sealProjectDependencies({projectId:buildProjectId,packageJson:file("package.json"),lockfile,secret});
    const nodes=[...workspace.nodes,...[["pnpm-lock.yaml",lockfile],["zoebuild-dependency-approval.json",approval]].map(([name,content])=>
      ({name,content,id:name,parentId:null,kind:"file",createdAt:1,updatedAt:1}))];
    ports.project.mockResolvedValue({sourceVersion:11,buildProjectId,status:"draft",stackId:"tanstack-start-v1",
      specification:{version:1,name:"Test",projectType:"fullstack-app",targets:["web"],requirements:{backend:true,database:false,
        auth:false,storage:false,payments:false,email:false,commerce:false},pages:["Home"],stackId:"tanstack-start-v1",
        deployment:{preference:"managed-runtime"}},workspace:{...workspace,nodes}});
    const state={nextStep:2,phase:"working" as const,fullyReadPaths:[path],observations:[],inspected:[],responseCorrections:0,
      stagedEdits:[{path,create:false,content:file(path)+"\n// first completed change\n"}]};
    ports.checkpoint.mockResolvedValue({sourceVersion:11,contentSha256:"sha",draft:{funding:"paid",state}});
    try{
      await db.$transaction(async tx=>{
        const identity=await tx.$queryRaw<{ok:boolean}[]>`SELECT current_database()='zoe_working_test' AND inet_server_addr() IS NULL AS ok`;
        if(!identity[0]?.ok)throw Error("LOCAL_DATABASE_REFUSED");
        await tx.$executeRaw`CREATE TEMP TABLE "BuildProject"(id text,"codeProjectId" text,status text) ON COMMIT DROP`;
        await tx.$executeRaw`CREATE TEMP TABLE "CodeProject"(id text,"ownerId" text,"currentVersion" integer,"archivedAt" timestamp) ON COMMIT DROP`;
        await tx.$executeRaw`CREATE TEMP TABLE "BuildRun"(id text,"buildProjectId" text,operation text,status text,"errorCode" text,
          meta jsonb,provider text,"createdAt" timestamp,"updatedAt" timestamp) ON COMMIT DROP`;
        await tx.$executeRaw`CREATE TEMP TABLE "ZoeBuildAgentCheckpoint"("buildProjectId" text,"operationId" text,"userId" text,
          "sourceVersion" integer,"commitOutcome" jsonb,"contentSha256" text,"nextStep" integer) ON COMMIT DROP`;
        await tx.$executeRaw`INSERT INTO "BuildProject" VALUES (${buildProjectId},'c','draft')`;
        await tx.$executeRaw`INSERT INTO "CodeProject" VALUES ('c',${userId},11,NULL)`;
        await tx.$executeRaw`INSERT INTO "ZoeBuildAgentCheckpoint" VALUES (${buildProjectId},${operationId},${userId},11,NULL,'sha',2)`;
        const meta={kind:"zoe-agent-execution-v1",userId,operationId,sourceVersion:11};
        await tx.$executeRaw`INSERT INTO "BuildRun" VALUES (${executionId},${buildProjectId},'ai_edit','running',NULL,${JSON.stringify(meta)}::jsonb,NULL,now(),now())`;
        Object.assign(ports.db,{$queryRaw:tx.$queryRaw.bind(tx),$executeRaw:tx.$executeRaw.bind(tx),$transaction:(fn:(t:typeof tx)=>unknown)=>fn(tx)});
        const watch=()=>readZoeAgentExecution({client:ports.db as typeof db,userId,buildProjectId});
        await offerWorkingPreview(scope,access,state);
        const first=await watch();
        if(!("working" in first)||!first.working)throw Error("No working checkpoint");
        const cursor=first.working.cursor;
        const source={access,buildProjectId,sourceVersion:cursor};
        const batch=await workingPreviewSource(source);
        expect(batch.request.files.find(f=>f.path===path)?.content).toContain("first completed change");
        expect(await batch.recheck()).toBe(true);
        await acknowledgeWorkingPreview(scope,"preview-a",cursor);
        expect(await workingLeaseHead(scope,"preview-a",cursor)).toBe(cursor);
        await expect(workingPreviewSource({...source,access:{...access,userId:"owner_b"}})).rejects.toThrow();
        await expect(workingPreviewSource({...source,buildProjectId:"project_b"})).rejects.toThrow();
        await offerWorkingPreview(scope,access,state);
        expect(await watch()).toMatchObject({working:{cursor}});
        state.nextStep++;
        state.stagedEdits[0]!.content+="// next batch\n";
        await offerWorkingPreview(scope,access,state);
        expect(await watch()).toMatchObject({working:{cursor:cursor+1}});
        await expect(workingPreviewSource(source)).rejects.toThrow();
        await acknowledgeWorkingPreview(scope,"preview-a",cursor+1);
        await expect(workingLeaseHead(scope,"preview-a",cursor)).rejects.toThrow();
        expect(await workingLeaseHead(scope,"preview-a",cursor,true)).toBe(cursor+1);
        await tx.$executeRaw`UPDATE "BuildRun" SET "errorCode"='AGENT_EXECUTION_STOP_REQUESTED'`;
        await expect(workingLeaseHead(scope,"preview-a",cursor+1)).rejects.toThrow();
        await tx.$executeRaw`UPDATE "BuildRun" SET "errorCode"=NULL`;
        await tx.$executeRaw`UPDATE "CodeProject" SET "currentVersion"=12`;
        await expect(workingLeaseHead(scope,"preview-a",cursor+1)).rejects.toThrow();
      },{timeout:20000});
    }finally{vi.unstubAllEnvs();await db.$disconnect();}
  },30000);
});
