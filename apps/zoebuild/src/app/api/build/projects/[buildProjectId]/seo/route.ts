import {NextResponse} from "next/server";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {acquireZoeGenerationOwnership} from "@zoeskoul/db/zoe-generation-ownership";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {saveOwnedSeoImage} from "@/lib/build/projectSeoImageServer";
import {defaultProjectSeoSettings,parseProjectSeoSettingsChange,readProjectSeoSettings,type ProjectSeoSettings} from "@/lib/build/projectSeoSettings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reply = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, {status, headers: {"Cache-Control": "no-store, max-age=0"}});

async function owned(req: Request, projectId: string) {
  const access = await loadCurrentBuildAccessSnapshot(req, {requireAuthority: true});
  if (!access.userId) return null;
  const row = await prisma.buildProject.findFirst({where: {id: projectId, status: {not: "archived"}, codeProject: {ownerId: access.userId, archivedAt: null}}, select: {id: true, codeProject: {select: {title: true, description: true,currentVersion:true}}, seoSettings: true}});
  if (!row) return null;
  return {ownerId: access.userId, projectId, row, settings: readProjectSeoSettings(row.seoSettings, defaultProjectSeoSettings(row.codeProject.title, row.codeProject.description))};
}

export async function GET(req: Request, ctx: {params: Promise<{buildProjectId: string}>}) {
  const {buildProjectId} = await ctx.params;
  const scope = await owned(req, buildProjectId);
  return scope ? reply({ok: true, settings: scope.settings,sourceVersion:scope.row.codeProject.currentVersion}) : reply({ok: false, code: "BUILD_FORBIDDEN"}, 403);
}

export async function PATCH(req: Request, ctx: {params: Promise<{buildProjectId: string}>}) {
  if (!enforceSameOriginPost(req)) return reply({ok: false, code: "BUILD_FORBIDDEN"}, 403);
  const {buildProjectId} = await ctx.params;
  const scope = await owned(req, buildProjectId);
  if (!scope) return reply({ok: false, code: "BUILD_FORBIDDEN"}, 403);
  const limited = await rateLimit(`zoebuild-project-seo:${scope.ownerId}:${buildProjectId}`, {bucket: "zoebuild-project-seo", limit: 30, window: "1 h"}).catch(() => null);
  if (!limited) return reply({ok: false, code: "BUILD_SERVICE_UNAVAILABLE"}, 503);
  if (!limited.ok) return reply({ok: false, code: "BUILD_RATE_LIMITED"}, 429);
  const raw = await req.text();
  if (raw.length > 16_384) return reply({ok: false, code: "SEO_INVALID"}, 400);
  let change: ReturnType<typeof parseProjectSeoSettingsChange> = null;
  let selection:{assetId:string;baseVersion:number}|null=null;
  try {
    const body=JSON.parse(raw);
    if(body&&typeof body==="object"&&"image" in body){
      const {image,...settings}=body;
      if(!image||Object.keys(image).sort().join(",")!=="assetId,baseVersion"||typeof image.assetId!=="string"||!/^asset_[a-f0-9]{32}$/.test(image.assetId)||!Number.isSafeInteger(image.baseVersion)||image.baseVersion<1)return reply({ok:false,code:"SEO_IMAGE_SOURCE_REQUIRED"},409);
      selection=image;
      change=parseProjectSeoSettingsChange(settings);
    }else change=parseProjectSeoSettingsChange(body);
  } catch { /* invalid JSON */ }
  if (!change) return reply({ok: false, code: "SEO_INVALID"}, 400);
  if(change.next.socialImagePath!==change.expected.socialImagePath&&change.next.socialImagePath!==null)return reply({ok:false,code:"SEO_INVALID"},400);
  if(JSON.stringify(scope.settings)!==JSON.stringify(change.expected))return reply({ok:false,code:"SEO_CONFLICT"},409);
  const lock = await acquireZoeGenerationOwnership(buildProjectId);
  if (!lock) return reply({ok: false, code: "BUILD_BUSY"}, 409);
  try {
    await lock.check();
    let sourceVersion=scope.row.codeProject.currentVersion;
    if(selection){
      const latest=await owned(req,buildProjectId);
      if(!latest||JSON.stringify(latest.settings)!==JSON.stringify(change.expected))return reply({ok:false,code:"SEO_CONFLICT"},409);
      const image=await saveOwnedSeoImage({ownerId:scope.ownerId,buildProjectId,assetId:selection.assetId,baseVersion:selection.baseVersion,check:()=>lock.check()});
      change={...change,next:{...change.next,socialImagePath:image.socialImagePath}};
      sourceVersion=image.sourceVersion;
    }
    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.buildProject.findFirst({where: {id: buildProjectId, status: {not: "archived"}, codeProject: {ownerId: scope.ownerId, archivedAt: null}}, select: {seoSettings: true, codeProject: {select: {title: true, description: true,currentVersion:true}}}});
      if (!current) return "not-found" as const;
      const actual = readProjectSeoSettings(current.seoSettings, defaultProjectSeoSettings(current.codeProject.title, current.codeProject.description));
      if ((selection&&current.codeProject.currentVersion!==sourceVersion)||JSON.stringify(actual) !== JSON.stringify(change!.expected)) return "conflict" as const;
      const updated = await tx.buildProject.updateMany({where: {id: buildProjectId, status: {not: "archived"}, codeProject: {ownerId: scope.ownerId, archivedAt: null}}, data: {seoSettings: change!.next}});
      await lock.check();
      return updated.count === 1 ? "updated" as const : "conflict" as const;
    }, {isolationLevel: "Serializable", timeout: 15_000});
    if (result === "not-found") return reply({ok: false, code: "BUILD_PROJECT_NOT_FOUND"}, 404);
    if (result !== "updated") return reply({ok: false, code: "SEO_CONFLICT"}, 409);
    return reply({ok: true, settings: change.next,sourceVersion});
  } catch(error) {
    const code=error instanceof Error?error.message:"";
    if(["SEO_IMAGE_SOURCE_REQUIRED","SEO_IMAGE_SOURCE_CONFLICT","SEO_IMAGE_PATH_CONFLICT","SEO_IMAGE_UNAVAILABLE"].includes(code))return reply({ok:false,code},409);
    return reply({ok: false, code: "SEO_UNAVAILABLE"}, 503);
  }
  finally { await lock.close(); }
}
