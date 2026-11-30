import { parseDetachedTanstackBuildRequest, splitDetachedTanstackBuildRequest, type ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";
import { resolveDetachedTanstackBuildSource, isResolvedDetachedTanstackSource } from "./tanstackDetachedMedia.js";

type AuthorityOptions = Readonly<{endpoint?: string; secret?: string; fetchImpl?: typeof fetch}>;

function authorityConnection(actorKey: string, options: AuthorityOptions) {
  const endpoint = options.endpoint ?? process.env.ZOEBUILD_PREVIEW_AUTHORITY_URL;
  const secret = options.secret ?? process.env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET;
  if (!endpoint || !secret || secret.length < 32 || !/^u:[0-9a-f]{64}$/.test(actorKey))
    throw new Error("Saved-source authority is not configured.");
  let url: URL;
  try { url = new URL(endpoint); }
  catch { throw new Error("Invalid saved-source authority endpoint."); }
  if (!(["https:", "http:"].includes(url.protocol)) || url.username || url.password || url.hash || url.search ||
      url.pathname !== "/api/internal/build/preview-source-authority")
    throw new Error("Invalid saved-source authority endpoint.");
  return {url,secret};
}

/** Private Runner -> ZoeBuild callback for the Phase 3F transaction's pre-
 * write and post-write checks. Not currently installed in a runtime route.
 * No local fallback or cached authorization is permitted on network failure.
 */
export async function assertCurrentTanstackSavedSourceAtZoeBuild(
  actorKey: string,
  request: ProductionBuildJobRequestV1,
  options: AuthorityOptions = {},
): Promise<void> {
  if (request.operation !== "production-build" || request.stackId !== "tanstack-start-v1" ||
      request.templateId !== "tanstack-start-v1") throw new Error("Saved-source authority is not configured.");
  const {url,secret} = authorityConnection(actorKey,options);
  const detached = isResolvedDetachedTanstackSource(request);
  if (detached && (process.env.ZOEBUILD_DETACHED_MEDIA_AUTHORITY_ENABLED !== "true" ||
      process.env.ZOEBUILD_DETACHED_MEDIA_PREVIEW_START_ENABLED !== "true"))
    throw new Error("Detached saved-source authority is disabled.");
  const body = detached
    ? {actorKey,request:splitDetachedTanstackBuildRequest(request).request,detachedMedia:"attest"}
    : {actorKey,request};

  try {
    const res = await (options.fetchImpl ?? fetch)(url.toString(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-zoebuild-preview-authority": secret,
      },
      body: JSON.stringify(body),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok || (await res.json() as {ok?:unknown})?.ok !== true)
      throw new Error("Saved-source authority rejected the request.");
  } catch {
    throw new Error("Saved-source authority rejected the request.");
  }
}

/** Internal opt-in reader for saved sources, not an admission route. The
 * authority validates the exact manifest before returning a bounded raw body.
 * The existing detached resolver then validates each file before materialization. */
export async function resolveCurrentDetachedTanstackSavedSourceAtZoeBuild(
  actorKey: string, input: unknown, options: AuthorityOptions = {},
): Promise<ProductionBuildJobRequestV1> {
  if (process.env.ZOEBUILD_DETACHED_MEDIA_AUTHORITY_ENABLED !== "true")
    throw new Error("Detached saved-source authority is disabled.");
  const request = parseDetachedTanstackBuildRequest(input);
  const {url,secret} = authorityConnection(actorKey,options);
  const expected = request.binaryManifest.reduce((sum,file)=>sum+file.sizeBytes,0);
  const signal = AbortSignal.timeout(10_000);
  const res = await (options.fetchImpl ?? fetch)(url.toString(), {
    method:"POST",headers:{"content-type":"application/json","x-zoebuild-preview-authority":secret},
    body:JSON.stringify({actorKey,request,detachedMedia:"read"}),cache:"no-store",redirect:"error",signal,
  });
  if (res.status !== 200 || res.headers.get("content-type") !== "application/octet-stream" ||
      res.headers.get("content-length") !== String(expected) ||
      (res.headers.get("content-encoding") && res.headers.get("content-encoding") !== "identity")) {
    await res.body?.cancel().catch(()=>undefined);
    throw new Error("Detached saved-source authority rejected the request.");
  }
  const bytes = Buffer.alloc(expected);
  const reader = res.body?.getReader();
  let offset = 0;
  if (reader) {
    try {
      for (;;) {
        const {done,value} = await reader.read();
        if (done) break;
        if (signal.aborted || offset + value.byteLength > expected)
          throw new Error("Detached saved-source response exceeds authorized length.");
        bytes.set(value,offset);
        offset += value.byteLength;
      }
    } catch (error) {
      await reader.cancel().catch(()=>undefined);
      throw error;
    } finally { reader.releaseLock(); }
  }
  if (signal.aborted || offset !== expected) throw new Error("Detached saved-source response length mismatch.");
  const slices = new Map<string,Uint8Array>();
  offset = 0;
  for (const descriptor of request.binaryManifest) {
    slices.set(descriptor.path,bytes.subarray(offset,offset+descriptor.sizeBytes));
    offset += descriptor.sizeBytes;
  }
  return resolveDetachedTanstackBuildSource(request,async (_source,file)=>{
    const value = slices.get(file.path);
    if (!value) throw new Error("Detached saved-source file missing.");
    return value;
  });
}
