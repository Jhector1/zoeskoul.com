import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES } from "@zoeskoul/build-executor-contracts";
import { attestCurrentTanstackSavedPreviewSource, readCurrentDetachedTanstackSavedPreviewMedia, type DetachedAuthorityStage } from "@/lib/build/reactPreviewSourceAttestationServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LIMIT = BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES;
function respond(ok: boolean, status: number) {
  return NextResponse.json({ ok }, { status, headers: {
    "Cache-Control": "no-store, max-age=0",
    "X-Content-Type-Options": "nosniff",
  } });
}

function validServiceSecret(value: string | null): boolean {
  const expected = process.env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET;
  if (!expected || expected.length < 32 || !value) return false;
  const a = Buffer.from(value, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readBoundedJson(req: Request): Promise<unknown> {
  if (!req.body) throw new Error("invalid_body");
  const reader = req.body.getReader();
  const chunks: Buffer[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > LIMIT) throw new Error("too_large");
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks, length).toString("utf8"));
}

/** Dedicated server-to-server authority, OFF by default. Never use browser
 * cookies, origin headers, or a browser-supplied actor as proof of service
 * identity. This endpoint only answers boolean; it never changes a preview.
 */
export async function POST(req: Request) {
  if (process.env.ZOEBUILD_PREVIEW_AUTHORITY_ENABLED !== "true")
    return respond(false, 503);
  if (!validServiceSecret(req.headers.get("x-zoebuild-preview-authority")))
    return respond(false, 403);
  const stated = req.headers.get("content-length");
  if (stated && (!/^\d+$/.test(stated) || Number(stated) > LIMIT))
    return respond(false, 413);
  let body: unknown;
  try { body = await readBoundedJson(req); }
  catch { return respond(false, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return respond(false, 400);
  const input = body as Record<string, unknown>;
  // A separately gated raw response; existing boolean attestation is unchanged.
  if (Object.keys(input).length === 3 && "actorKey" in input && "request" in input &&
      (input.detachedMedia === "read" || input.detachedMedia === "attest")) {
    if (process.env.ZOEBUILD_DETACHED_MEDIA_AUTHORITY_ENABLED !== "true") return respond(false, 503);
    const started = performance.now();
    const mode = input.detachedMedia;
    let stage: DetachedAuthorityStage = "manifest_parse";
    let status = 503;
    let mediaBytes: number | null = null;
    let cacheStats:{cacheHits:number;r2Reads:number;r2Bytes:number}|null=null;
    try {
      const bytes = await readCurrentDetachedTanstackSavedPreviewMedia({actorKey:input.actorKey, request:input.request, mode,
        reportStage: (value) => { stage = value; },reportCache: value=>{cacheStats=value;}});
      if (bytes === null) { status = 409; return respond(false, status); }
      mediaBytes = bytes.byteLength;
      status = 200;
      // Repeat the full owner/revision/dependency/byte verification, but do
      // not send the media again for pre-launch and post-readiness checks.
      if (input.detachedMedia === "attest") return respond(true, 200);
      return new Response(new Uint8Array(bytes), {status:200, headers:{
        "Content-Type":"application/octet-stream", "Content-Length":String(bytes.byteLength),
        "Cache-Control":"no-store, max-age=0", "X-Content-Type-Options":"nosniff",
      }});
    } catch { status = 503; return respond(false, status); }
    finally {
      if (process.env.NODE_ENV === "development") {
        console.info("[ZOE-SOURCE-AUTHORITY]", JSON.stringify({mode, stage, status, mediaBytes, cacheStats,
          elapsedMs: Math.round(performance.now() - started)}));
      }
    }
  }
  if (Object.keys(input).length !== 2 || !("actorKey" in input) || !("request" in input))
    return respond(false, 400);
  try {
    const permitted = await attestCurrentTanstackSavedPreviewSource({
      actorKey: input.actorKey, request: input.request,
    });
    return respond(permitted, permitted ? 200 : 409);
  } catch {
    // DB outage and unexpected failures must never become authorization.
    return respond(false, 503);
  }
}
