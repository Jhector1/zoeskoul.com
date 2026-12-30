import { mailApplication, mailProductionRuntimeConfigured, mailStagingRuntimeConfigured } from "@zoeskoul/app-config/accounts";
import { mailDesignLimits } from "@zoeskoul/platform-server/mail/sdk";
import { growth, permit } from "@zoeskoul/platform-server/mail/policy";
import { db, type Actor, type Tx } from "./store";
import { localMailEnabled } from "./runtimePolicy";
import { attestMailRuntime, publicSelector } from "./runtime";
import { projectAccess, storageUsed } from "./applications";
import { mediaLimit, payloadPointer, persistObject, readPayload } from "./payloadStorage";
import { bounded, digest, need, scan } from "./provider";
import { str, type Input } from "./input";

export function publicationOrigin() {
  if (process.env.ZOEMAIL_PUBLICATION !== "1") return null;
  // A previously published pin stays readable when Studio is turned off.
  if (mailProductionRuntimeConfigured()) return mailApplication.productionOrigin;
  if (mailStagingRuntimeConfigured()) return mailApplication.stagingOrigin;
  if (localMailEnabled()) return "https://mail.example.invalid";
  return null;
}
const path = /^\/images\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\.png$/;
function imagePath(id:string) {
  const selector=publicSelector();
  return "/images/"+(selector?selector+"-":"")+id+".png";
}
export function publicationId(url: string) {
  const origin = publicationOrigin();
  if(!origin || !url.startsWith(origin))return undefined;
  const selector=publicSelector(), pathname=url.slice(origin.length);
  if(!selector)return path.exec(pathname)?.[1];
  const prefix="/images/"+selector+"-";
  if(!pathname.startsWith(prefix))return undefined;
  return path.exec("/images/"+pathname.slice(prefix.length))?.[1];
}
type Asset = { id: string; name: string; sha: string };
export async function catalog(tx: Tx, tenantId: string, projectId: string, owner: string, refs?: string[]) {
  const origin = publicationOrigin();
  if (!origin) return [];
  const ids = refs?.map(publicationId).filter((v): v is string => !!v);
  const rows = await tx.mailPublication.findMany({
    where: { tenantId, projectId, actor: owner, ...(ids ? { id: { in: ids } } : {}) },
    orderBy: { createdAt: "desc" }, take: ids ? ids.length : mailDesignLimits.media,
  });
  if (!rows.length) return [];
  const hashes = rows.map(row => row.sourceHash);
  const assets = await tx.$queryRaw<Asset[]>`SELECT * FROM public.mail_media(${tenantId},${projectId},${owner},${hashes}::text[]) LIMIT 600`;
  return rows.flatMap(row => {
    const asset = assets.find(a => a.id === row.assetId && a.sha === row.sourceHash);
    return asset ? [{ id: row.id, name: asset.name.slice(0,240), url: origin + imagePath(row.id) }] : [];
  });
}

// Only an exact copy of a ready, owned Builder raster may enter this path.
// Decode after scanning, strip metadata, never serve the original input.
export async function raster(raw: Buffer) {
  need(raw.length > 0 && raw.length <= 2_000_000, "TOO_LARGE");
  const png = raw.subarray(0,8).equals(Buffer.from("89504e470d0a1a0a","hex"));
  const jpeg = raw.subarray(0,3).equals(Buffer.from("ffd8ff","hex"));
  need(png || jpeg, "UNSAFE_ATTACHMENT");
  await scan(raw);
  // Resolve Next's installed native dependency server-side. Webpack must
  // never inline a platform-specific libvips loader into the route.
  const { createRequire } = process.getBuiltinModule("module");
  const fromApp = createRequire(process.cwd() + "/package.json");
  const sharp: ReturnType<typeof import("next/dist/server/image-optimizer.js").getSharp> =
    createRequire(fromApp.resolve("next/package.json"))("sharp");
  const image = sharp(raw, { failOn: "warning", limitInputPixels: 4_000_000 });
  const info = await image.metadata();
  need(info.format === (png ? "png" : "jpeg") && (info.pages ?? 1) === 1 &&
    info.width > 0 && info.height > 0 && info.width <= 4096 && info.height <= 4096, "UNSAFE_ATTACHMENT");
  const bytes = await image.rotate().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
    .png().timeout({ seconds: 4 }).toBuffer();
  need(bytes.length <= mediaLimit, "TOO_LARGE");
  await scan(bytes);
  return bytes;
}
export async function publish(actor: Actor, projectId: string, input: Input) {
  const origin = publicationOrigin();
  need(origin, "MAIL_DISABLED");
  const { tenantId } = actor;
  const encoded = str(input.image, 2_666_668);
  const raw = Buffer.from(encoded, "base64");
  need(raw.toString("base64") === encoded && raw.length > 0);
  const sourceHash = digest(raw);
  const authorize = async (tx: Tx) => {
    const ctx = await projectAccess(tx, actor, projectId, "mail.studio");
    permit(ctx, "mail.approve");
    const [asset] = await tx.$queryRaw<Asset[]>`SELECT * FROM public.mail_media(${tenantId},${projectId},${ctx.userId},ARRAY[${sourceHash}]::text[]) ORDER BY id LIMIT 1`;
    need(asset && asset.sha === sourceHash, "MAIL_DENIED");
    return { ctx, asset };
  };
  const { asset } = await db().$transaction(authorize);
  const bytes = await raster(raw);
  const approval = digest(JSON.stringify([tenantId, projectId, actor.identity.userId, asset.id, sourceHash, digest(bytes)]));
  if (input.action === "design.reviewImage") return { approval, name: asset.name, preview: bytes.toString("base64") };
  need(input.action === "design.publishImage" && input.approval === approval && input.publicConsent === true, "MAIL_DENIED");
  let id = "";
  await persistObject(tenantId, "media", async tx => {
    const current = await authorize(tx);
    need(current.asset.id === asset.id, "STALE_MESSAGE");
    return { ctx: current.ctx, bytes: Uint8Array.from(bytes) };
  }, async (tx, objectKey) => {
    const key = { tenantId, projectId, assetId: asset.id, sourceHash, objectKey };
    const { ctx } = await authorize(tx);
    growth(ctx, "storageBytes", await storageUsed(tx, tenantId), 0);
    const existing = await tx.mailPublication.findFirst({ where: key });
    const pin = existing ?? await tx.mailPublication.create({ data: { ...key, actor: ctx.userId } });
    need(pin.actor === ctx.userId, "MAIL_DENIED");
    id = pin.id;
  });
  need(id, "STALE_MESSAGE");
  return { id, name: asset.name, url: origin + imagePath(id) };
}

// Recipient access uses only the random publication ID and a fixed tenant.
// Source ownership is intentionally checked on reuse, never on recipient reads.
export const recipientImage = bounded(4, async (tenantId: string, url: string) => {
  const id = publicationId(url);
  need(id && tenantId === process.env.ZOEMAIL_BUSINESS, "NOT_AVAILABLE");
  await attestMailRuntime(tenantId);
  const pointer = await db().$transaction(async tx => {
    const pin = await tx.mailPublication.findUniqueOrThrow({ where: { tenantId_id: { tenantId, id } } });
    return payloadPointer(tx, tenantId, "media", null, pin.objectKey);
  });
  const bytes = await readPayload(tenantId, "media", pointer);
  need(bytes && bytes.subarray(0,8).equals(Buffer.from("89504e470d0a1a0a","hex")));
  return bytes;
});
