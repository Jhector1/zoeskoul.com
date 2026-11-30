import { NextResponse } from "next/server";
import { BuildAccessError, getBuildProjectCommand } from "@zoeskoul/build-application";
import { enforceSameOriginPost, exceedsContentLength } from "@zoeskoul/platform-server/http";
import { prisma } from "@zoeskoul/platform-server/prisma";
import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { createPrismaBuildProjectReader } from "@/lib/build/readBuildProjects";
import { parseZoeChatSubmission } from "@/lib/build/zoeChatHistoryContract";
import {decodeZoeVersionChatScope, matchingZoeVersionScope, scopeForCodeProject} from "@/lib/build/zoeVersionChatScope";
import {Prisma} from "@zoeskoul/db";
import {zoeChatAncestors,ZOE_CHAT_REVISION_SCAN_LIMIT} from "@/lib/build/zoeChatRevisionAncestry";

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
    access, buildProjectId, reader: createPrismaBuildProjectReader(prisma),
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

export async function GET(req: Request, ctx: Context) {
  const {buildProjectId} = await ctx.params;
  try {
    const auth = await ownedProject(req, buildProjectId);
    if (auth.kind === "unauthorized") return reply({ok:false,code:"BUILD_AUTH_REQUIRED"},401);
    if (auth.kind === "missing") return reply({ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
    const requested = new URL(req.url).searchParams;
    if (requested.size !== 2) return reply({ok:false,code:"BUILD_CHAT_SCOPE_REQUIRED"},400);
    const expected = decodeZoeVersionChatScope({
      savedVersion:Number(requested.get("savedVersion")),
      sourceVersion:Number(requested.get("sourceVersion")),
    });
    return await prisma.$transaction(async tx => {
      const scope = await currentScope(tx,auth.codeProjectId,auth.userId);
      if (!scope) return reply({ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
      if (!matchingZoeVersionScope(expected,scope))
        return reply({ok:false,code:"BUILD_CHAT_VERSION_STALE",...scope},409);
      const rows = await tx.zoeBuildChatMessage.findMany({
        where: {buildProjectId,savedVersion:scope.savedVersion},
        orderBy: [{createdAt:"desc"},{id:"desc"}],
        take: KEEP_MESSAGES, select: {clientTurnId:true,role:true,text:true},
      });
      // One selected-version bucket owns the tail and existing AI context.
      // Earlier display turns are allowed only through persisted revision ancestry.
      const messages = rows.reverse().filter(row =>
        row.role === "user" || row.role === "assistant",
      ).map(row => ({clientTurnId:row.clientTurnId,role:row.role,text:row.text}));
      const remaining=KEEP_MESSAGES-messages.length;
      const links=remaining>0 ? await tx.codeProjectRevision.findMany({
        where:{projectId:auth.codeProjectId,version:{lte:scope.savedVersion}},
        orderBy:{version:"desc"},take:ZOE_CHAT_REVISION_SCAN_LIMIT,
        select:{version:true,meta:true,createdAt:true,note:true},
      }) : [];
      const ancestors=zoeChatAncestors(scope.savedVersion,links);
      const prefix=remaining>0 && ancestors.length ? await tx.zoeBuildChatMessage.findMany({
        where:{buildProjectId,OR:ancestors},orderBy:[{createdAt:"desc"},{id:"desc"}],
        take:remaining,select:{clientTurnId:true,role:true,text:true,savedVersion:true},
      }) : [];
      const timeline=[...prefix.reverse().filter(row=>row.role==="user" || row.role==="assistant"),
        ...messages.map(row=>({...row,savedVersion:scope.savedVersion}))];
      return reply({ok:true,...scope,messages,timeline});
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
  const older = await tx.zoeBuildChatMessage.findMany({
    where:{buildProjectId,savedVersion:scope.savedVersion},
    orderBy:[{createdAt:"desc"},{id:"desc"}],skip:KEEP_MESSAGES,select:{id:true},
  });
  if (older.length) await tx.zoeBuildChatMessage.deleteMany({
    where:{buildProjectId,savedVersion:scope.savedVersion,id:{in:older.map(row=>row.id)}},
  });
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
