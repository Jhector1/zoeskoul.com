import { NextResponse } from "next/server";
import { BuildAccessError, getBuildProjectCommand } from "@zoeskoul/build-application";
import { enforceSameOriginPost, exceedsContentLength } from "@zoeskoul/platform-server/http";
import { prisma } from "@zoeskoul/platform-server/prisma";
import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { createPrismaBuildProjectReader } from "@/lib/build/readBuildProjects";
import { parseZoeChatSubmission } from "@/lib/build/zoeChatHistoryContract";
import {decodeZoeVersionChatScope, matchingZoeVersionScope, scopeForCodeProject} from "@/lib/build/zoeVersionChatScope";
import {Prisma} from "@zoeskoul/db";
import {readZoeChatAncestors,zoeChatScopeBatches,ZOE_CHAT_REVISION_SCAN_LIMIT} from "@/lib/build/zoeChatRevisionAncestry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Safety guard on HTTP payload, not an AI answer-length quota.
const MAX_BODY_BYTES = 512 * 1024;
const KEEP_MESSAGES = 120;

type Context = { params: Promise<{ buildProjectId: string }> };
function reply(data: Record<string, unknown>, status = 200) {
  const response = NextResponse.json(data, { status });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

async function ownedProject(req: Request, buildProjectId: string) {
  const access = await loadCurrentBuildAccessSnapshot(req);
  if (!access.userId) return { kind: "unauthorized" as const };
  const project = await getBuildProjectCommand({
    access, buildProjectId, reader: createPrismaBuildProjectReader(prisma,{allowUncommitted:true,metadataOnly:true}),
  });
  if (!project || project.status === "archived") return { kind: "missing" as const };
  return { kind: "authorized" as const, codeProjectId: project.codeProjectId, userId: access.userId };
}

// GET and POST both verify the same canonical CodeProject.ownerId authorization.
// Generic CodeProject sharing and public preview tokens do not grant chat access.
async function currentScope(tx: Pick<typeof prisma,"codeProject">, projectId:string, ownerId:string) {
  const source = await tx.codeProject.findFirst({
    where:{id:projectId,ownerId,archivedAt:null}, select:{currentVersion:true,meta:true},
  });
  return source ? scopeForCodeProject(source.currentVersion,source.meta) : null;
}

type ChatScopeFilter=Prisma.ZoeBuildChatMessageWhereInput;
const timelineSelect={id:true,clientTurnId:true,role:true,text:true,savedVersion:true} as const;
const timelineOrder=[{createdAt:"desc" as const},{id:"desc" as const}];

async function ancestry(tx:Prisma.TransactionClient,buildProjectId:string,selected:number){
  return readZoeChatAncestors(selected,atOrBelow=>tx.zoeBuildChatLineage.findMany({
    where:{buildProjectId,version:{lte:atOrBelow}},orderBy:{version:"desc"},take:ZOE_CHAT_REVISION_SCAN_LIMIT,
    select:{version:true,meta:true,createdAt:true,note:true},
  }));
}

/** Each chunk contributes at most one page. Re-merge in PostgreSQL using the
 * identical order, including its ID collation, with at most two pages of IDs. */
async function timelineRows(tx:Prisma.TransactionClient,buildProjectId:string,scopes:readonly ChatScopeFilter[],take:number,before?:{id:string;createdAt:Date}){
  let best:Prisma.ZoeBuildChatMessageGetPayload<{select:typeof timelineSelect}>[]=[];
  for(const batch of zoeChatScopeBatches(scopes)){
    const rows=await tx.zoeBuildChatMessage.findMany({where:{buildProjectId,...(before?{AND:[{OR:batch},{OR:[
      {createdAt:{lt:before.createdAt}},{createdAt:before.createdAt,id:{lt:before.id}}]}]}:{OR:batch})},
      orderBy:timelineOrder,take,select:timelineSelect});
    if(!best.length){best=rows;continue;}
    if(!rows.length)continue;
    best=await tx.zoeBuildChatMessage.findMany({where:{buildProjectId,id:{in:[...best,...rows].map(row=>row.id)}},
      orderBy:timelineOrder,take,select:timelineSelect});
  }
  return best.map(({id:_,...row})=>row);
}

export async function GET(req: Request, ctx: Context) {
  const {buildProjectId} = await ctx.params;
  try {
    const auth = await ownedProject(req, buildProjectId);
    if (auth.kind === "unauthorized") return reply({ok:false,code:"BUILD_AUTH_REQUIRED"},401);
    if (auth.kind === "missing") return reply({ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
    const requested = new URL(req.url).searchParams;
    const before=requested.get("before");
    if (requested.size !== (before===null?2:3) || (before!==null&&!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(before)))
      return reply({ok:false,code:"BUILD_CHAT_SCOPE_REQUIRED"},400);
    if (!requested.has("savedVersion") || !requested.has("sourceVersion") || !/^(0|[1-9]\d{0,8})$/.test(requested.get("savedVersion")!) || !/^(0|[1-9]\d{0,8})$/.test(requested.get("sourceVersion")!))
      return reply({ok:false,code:"BUILD_CHAT_SCOPE_REQUIRED"},400);
    const expected = decodeZoeVersionChatScope({
      savedVersion:Number(requested.get("savedVersion")),
      sourceVersion:Number(requested.get("sourceVersion")),
    });
    return await prisma.$transaction(async tx => {
      const scope = await currentScope(tx,auth.codeProjectId,auth.userId);
      if (!scope) return reply({ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
      if (!matchingZoeVersionScope(expected,scope))
        return reply({ok:false,code:"BUILD_CHAT_VERSION_STALE",...scope},409);
      if(before!==null){
        const allowed=[{savedVersion:scope.savedVersion},...await ancestry(tx,buildProjectId,scope.savedVersion)];
        let cursor:{id:string;createdAt:Date}|null=null;
        for(const batch of zoeChatScopeBatches(allowed)){
          cursor=await tx.zoeBuildChatMessage.findFirst({where:{buildProjectId,clientTurnId:before,OR:batch},select:{id:true,createdAt:true}});
          if(cursor)break;
        }
        if(!cursor)return reply({ok:false,code:"BUILD_CHAT_CURSOR_INVALID"},409);
        const older=await timelineRows(tx,buildProjectId,allowed,KEEP_MESSAGES,cursor);
        return reply({ok:true,...scope,messages:[],timeline:older.reverse(),hasOlder:older.length===KEEP_MESSAGES});
      }
      const rows = await tx.zoeBuildChatMessage.findMany({
        where: {buildProjectId,savedVersion:scope.savedVersion},
        orderBy: [{createdAt:"desc"},{id:"desc"}],
        take: KEEP_MESSAGES, select: {clientTurnId:true,role:true,text:true},
      });
      // One selected-version bucket owns the tail and existing AI context.
      // Earlier display turns are allowed only through persisted revision ancestry.
      const selected=rows.reverse();
      let messages=selected.filter(row=>row.role==="user"||row.role==="assistant");
      // Activity must not consume the bounded conversation context window.
      if(selected.some(row=>row.role==="activity"))messages=(await tx.zoeBuildChatMessage.findMany({
        where:{buildProjectId,savedVersion:scope.savedVersion,role:{in:["user","assistant"]}},
        orderBy:[{createdAt:"desc"},{id:"desc"}],take:KEEP_MESSAGES,select:{clientTurnId:true,role:true,text:true},
      })).reverse();
      const remaining=KEEP_MESSAGES-selected.length;
      const ancestors=remaining>0?await ancestry(tx,buildProjectId,scope.savedVersion):[];
      const prefix=remaining>0 && ancestors.length ? await timelineRows(tx,buildProjectId,ancestors,remaining) : [];
      const timeline=[...prefix.reverse(),...selected.map(row=>({...row,savedVersion:scope.savedVersion}))];
      return reply({ok:true,...scope,messages,timeline,hasOlder:timeline.length===KEEP_MESSAGES});
    },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
  } catch (error) {
    if (error instanceof BuildAccessError) return reply({ok:false,code:error.code},
      error.code === "BUILD_AUTH_REQUIRED" ? 401 : 403);
    console.error("[ZoeBuild version chat] GET failed", {errorType:error instanceof Error?error.name:"Unknown"});
    return reply({ok:false,code:"BUILD_CHAT_UNAVAILABLE"},503);
  }
}

export async function POST(req: Request, ctx: Context) {
  if (!enforceSameOriginPost(req)) return reply({ok:false,code:"BUILD_FORBIDDEN"},403);
  if (exceedsContentLength(req, MAX_BODY_BYTES)) return reply({ok:false,code:"BUILD_CHAT_INPUT_INVALID"},400);
  const { buildProjectId } = await ctx.params;
  try {
    const auth = await ownedProject(req, buildProjectId);
    if (auth.kind === "unauthorized") return reply({ok:false,code:"BUILD_AUTH_REQUIRED"},401);
    if (auth.kind === "missing") return reply({ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
    const raw = await req.text();
    if (Buffer.byteLength(raw,"utf8") > MAX_BODY_BYTES) return reply({ok:false,code:"BUILD_CHAT_INPUT_INVALID"},400);
    let json: unknown;
    try { json = JSON.parse(raw); } catch { return reply({ok:false,code:"BUILD_CHAT_INPUT_INVALID"},400); }
const submission = parseZoeChatSubmission(json);
const expected = decodeZoeVersionChatScope(json);
if (!submission || !expected) return reply({ok:false,code:"BUILD_CHAT_INPUT_INVALID"},400);
return await prisma.$transaction(async tx => {
  const scope = await currentScope(tx,auth.codeProjectId,auth.userId);
  if (!scope) return reply({ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
  if (!matchingZoeVersionScope(scope,expected))
    return reply({ok:false,code:"BUILD_CHAT_VERSION_STALE",...scope},409);
  const inserted = await tx.zoeBuildChatMessage.createMany({
    data:[{buildProjectId,savedVersion:scope.savedVersion,...submission}],skipDuplicates:true,
  });
  if (inserted.count === 0) {
    const existing = await tx.zoeBuildChatMessage.findUnique({
      where:{buildProjectId_clientTurnId:{buildProjectId,clientTurnId:submission.clientTurnId}},
      select:{role:true,text:true,savedVersion:true},
    });
    if (!existing || existing.role!==submission.role || existing.text!==submission.text ||
        existing.savedVersion!==scope.savedVersion)
      return reply({ok:false,code:"BUILD_CHAT_ID_CONFLICT"},409);
  }
  // KEEP_MESSAGES is a read page size, never a destructive retention policy.
  // Older turns remain available through the same owner/version-scoped endpoint.
  return reply({ok:true,...scope});
},{isolationLevel:Prisma.TransactionIsolationLevel.Serializable});
  } catch (error) {
    if (error instanceof BuildAccessError) return reply({ok:false,code:error.code},
      error.code === "BUILD_AUTH_REQUIRED" ? 401 : 403);
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2034")
      return reply({ok:false,code:"BUILD_CHAT_VERSION_STALE"},409);
    console.error("[ZoeBuild chat history] POST failed", {errorType:error instanceof Error?error.name:"Unknown"});
    return reply({ok:false,code:"BUILD_CHAT_UNAVAILABLE"},503);
  }
}
