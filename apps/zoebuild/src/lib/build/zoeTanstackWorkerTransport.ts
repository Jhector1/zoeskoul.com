import "server-only";
import { createHash } from "node:crypto";
import { BuildExecutorContractError, encodeDetachedWorkerFrame, requiresDetachedWorkerTransport,
  splitDetachedTanstackBuildRequest, type ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";

/** Keep unsaved candidate authority separate from the saved-revision reader.
 * The service-authenticated caller owns the exact candidate and dependency seal.
 * No temporary revision, remote URL, new R2 object or upload journal. */
export function detachedWorkerBody(request: ProductionBuildJobRequestV1): ArrayBuffer | undefined {
  if (!requiresDetachedWorkerTransport(request)) return undefined;
  if (process.env.ZOEBUILD_DETACHED_MEDIA_WORKER_ENABLED !== "true")
    throw new BuildExecutorContractError("Detached Worker transport is disabled.");
  const split = splitDetachedTanstackBuildRequest(request);
  const bytes = split.binaryFiles.map(file=>{
    const raw = Buffer.from(file.data,"base64");
    if (raw.byteLength !== file.sizeBytes || raw.toString("base64") !== file.data ||
        `sha256:${createHash("sha256").update(raw).digest("hex")}` !== file.checksum)
      throw new BuildExecutorContractError("Detached Worker source bytes do not match manifest.");
    return raw;
  });
  const frame = encodeDetachedWorkerFrame(split.request,bytes);
  // Allocate an ArrayBuffer explicitly for fetch BodyInit compatibility.
  const body = new ArrayBuffer(frame.byteLength);
  new Uint8Array(body).set(frame);
  return body;
}
